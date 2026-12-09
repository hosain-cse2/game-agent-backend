import { randomUUID } from 'node:crypto'
import { HttpError } from '../../core/errors/http-error'
import type { LlmMessage, LlmProvider, LlmResponse } from '../../integrations/llm/llm.types'
import type { ChatRequest, ChatResponse } from './chat.types'
import type { Conversation, ConversationStore } from './conversation.store'
import { addTurnUsage, EMPTY_CONVERSATION_USAGE } from './conversation.usage'

export const SYSTEM_PROMPT =
    'You are GameAgent, a video game assistant. Keep your answers under 60 words. Only recommend games relevant to the user request. You can use information from the current conversation, but never claim to have saved anything to a user profile, persistent memory or external storage.'

export const TEMPERATURE = 1
export const MAX_OUTPUT_TOKENS = 1024

export type ChatService = {
    sendMessage: (request: ChatRequest) => Promise<ChatResponse>
}

// The subset of console the service needs, so tests can pass a fake.
export type Logger = Pick<Console, 'info'>

type ChatServiceDeps = {
    llm: LlmProvider
    conversations: ConversationStore
    logger?: Logger
}

// The backend owns conversation history: clients send only the conversation ID
// and their latest message, and the full history is resent to the stateless LLM.
export const createChatService = ({
    llm,
    conversations,
    logger = console,
}: ChatServiceDeps): ChatService => {
    // Conversations currently waiting for a reply. Guards this process only.
    const inFlight = new Set<string>()

    // Sends the whole conversation (no truncation yet).
    const generateAnswer = (messages: readonly LlmMessage[]): Promise<LlmResponse> =>
        llm.generate({
            systemPrompt: SYSTEM_PROMPT,
            messages,
            temperature: TEMPERATURE,
            maxOutputTokens: MAX_OUTPUT_TOKENS,
        })

    // Token counts and IDs only: never message content or keys. Called after the
    // turn is saved, and a logging failure must not turn a saved turn into an error.
    const logUsage = (conversation: Conversation, response: LlmResponse): void => {
        try {
            logger.info('LLM usage', {
                // Shortened: enough to correlate log lines, but anyone with the full ID
                // can continue the conversation (there is no authentication yet).
                conversationId: conversation.id.slice(0, 8),
                model: response.model,
                turn: response.usage ?? 'unreported',
                conversation: conversation.usage,
            })
        } catch {
            // Ignored on purpose: the reply is already saved and must still be returned.
        }
    }

    const toResponse = (conversationId: string, content: string): ChatResponse => ({
        conversationId,
        message: {
            id: randomUUID(),
            role: 'assistant',
            content,
            createdAt: new Date().toISOString(),
        },
    })

    // The conversation is created only after a successful reply, so a failed
    // first message leaves nothing behind. Nobody knows its ID before then,
    // so it needs no in-flight guard.
    const startConversation = async (message: string): Promise<ChatResponse> => {
        const userMessage: LlmMessage = { role: 'user', content: message }
        const response = await generateAnswer([userMessage])
        // Models often end with a newline; the chat UI doesn't need it.
        const content = response.text.trim()
        const conversation = conversations.create(
            [userMessage, { role: 'assistant', content }],
            addTurnUsage(EMPTY_CONVERSATION_USAGE, response.usage),
        )
        logUsage(conversation, response)
        return toResponse(conversation.id, content)
    }

    const continueConversation = async (
        conversationId: string,
        message: string,
    ): Promise<ChatResponse> => {
        const conversation = conversations.get(conversationId)
        if (conversation === undefined) {
            // Never silently start a new one: the client would lose its context unnoticed.
            throw new HttpError(404, 'Conversation not found')
        }
        // Node runs this synchronously, with no await between the check and the
        // add, so two requests can't both pass the check.
        if (inFlight.has(conversationId)) {
            throw new HttpError(
                409,
                'This conversation is still waiting for a reply. Please try again shortly.',
            )
        }
        inFlight.add(conversationId)

        try {
            const userMessage: LlmMessage = { role: 'user', content: message }
            const inferenceMessages = [...conversation.messages, userMessage]
            const response = await generateAnswer(inferenceMessages)
            const content = response.text.trim()
            // Save the whole turn and its usage together, only after success: a
            // failure changes nothing, and each turn's usage is added exactly once.
            // `conversation` is still current: the in-flight guard blocks other writers.
            const saved = conversations.update(
                conversationId,
                [...inferenceMessages, { role: 'assistant', content }],
                addTurnUsage(conversation.usage, response.usage),
            )
            logUsage(saved, response)
            return toResponse(conversationId, content)
        } finally {
            inFlight.delete(conversationId)
        }
    }

    return {
        sendMessage: ({ conversationId, message }) =>
            conversationId === undefined
                ? startConversation(message)
                : continueConversation(conversationId, message),
    }
}
