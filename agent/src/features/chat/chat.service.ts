import { randomUUID } from 'node:crypto'
import { HttpError } from '../../core/errors/http-error'
import type { LlmMessage, LlmProvider } from '../../integrations/llm/llm.types'
import type { ChatRequest, ChatResponse } from './chat.types'
import type { ConversationStore } from './conversation.store'

export const SYSTEM_PROMPT =
    'You are GameAgent, a video game assistant. Keep your answers under 60 words. Only recommend games relevant to the user request. You can use information from the current conversation, but never claim to have saved anything to a user profile, persistent memory or external storage.'

export const TEMPERATURE = 1
export const MAX_OUTPUT_TOKENS = 1024

export type ChatService = {
    sendMessage: (request: ChatRequest) => Promise<ChatResponse>
}

type ChatServiceDeps = {
    llm: LlmProvider
    conversations: ConversationStore
}

// The backend owns conversation history: clients send only the conversation ID
// and their latest message, and the full history is resent to the stateless LLM.
export const createChatService = ({ llm, conversations }: ChatServiceDeps): ChatService => {
    // Conversations currently waiting for a reply. Guards this process only.
    const inFlight = new Set<string>()

    // Sends the whole conversation (no truncation yet) and returns the reply text.
    const generateAnswer = async (messages: readonly LlmMessage[]): Promise<string> => {
        const response = await llm.generate({
            systemPrompt: SYSTEM_PROMPT,
            messages,
            temperature: TEMPERATURE,
            maxOutputTokens: MAX_OUTPUT_TOKENS,
        })
        // Models often end with a newline; the chat UI doesn't need it.
        return response.text.trim()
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
        const content = await generateAnswer([userMessage])
        const conversation = conversations.create([userMessage, { role: 'assistant', content }])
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
            const content = await generateAnswer(inferenceMessages)
            // Save the whole turn only after success: a failure changes nothing.
            conversations.update(conversationId, [
                ...inferenceMessages,
                { role: 'assistant', content },
            ])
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
