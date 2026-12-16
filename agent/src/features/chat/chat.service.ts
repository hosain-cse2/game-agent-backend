import { randomUUID } from 'node:crypto'
import { HttpError } from '../../core/errors/http-error'
import type { LlmMessage, LlmProvider, LlmResponse } from '../../integrations/llm/llm.types'
import type { ChatRequest, ChatResponse } from './chat.types'
import type { ContextConfig } from './context.config'
import {
    DEFAULT_CONTEXT_CONFIG,
    calculateEffectiveInputBudget,
    parseContextConfig,
} from './context.config'
import type { SelectedContext } from './context.selector'
import { selectContext } from './context.selector'
import type { Conversation, ConversationStore } from './conversation.store'
import { addTurnUsage, EMPTY_CONVERSATION_USAGE } from './conversation.usage'
import { estimateTextTokens } from './token.estimator'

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
    // Defaults to DEFAULT_CONTEXT_CONFIG; tests pass smaller budgets.
    contextConfig?: ContextConfig
}

export const MESSAGE_TOO_LONG =
    'Your message is too long for the assistant to process. Please shorten it and try again.'

// The backend owns conversation history: clients send only the conversation ID
// and their latest message. The full history is always stored, but only the
// newest turns that fit the input budget are sent to the stateless LLM.
export const createChatService = ({
    llm,
    conversations,
    logger = console,
    contextConfig = DEFAULT_CONTEXT_CONFIG,
}: ChatServiceDeps): ChatService => {
    // Fail when the app is built, not on the first request: an invalid setting,
    // or a system prompt that can never fit, is a server configuration error.
    const validatedContextConfig = parseContextConfig(contextConfig)
    const effectiveInputBudget = calculateEffectiveInputBudget(validatedContextConfig)
    if (estimateTextTokens(SYSTEM_PROMPT, validatedContextConfig) > effectiveInputBudget) {
        throw new Error(
            'Invalid context configuration: the system prompt alone exceeds the effective input budget',
        )
    }

    // Conversations currently waiting for a reply. Guards this process only.
    const inFlight = new Set<string>()

    // The inference context: never used to build the stored history, which
    // always comes from the complete conversation instead.
    const selectInferenceContext = (
        history: readonly LlmMessage[],
        userMessage: LlmMessage,
    ): SelectedContext => {
        const selection = selectContext({
            history,
            systemPrompt: SYSTEM_PROMPT,
            userMessage,
            config: validatedContextConfig,
        })
        if (!selection.fits) {
            // Only the user's own message can push the mandatory context over the
            // budget (the system prompt was checked above), so it is a client error.
            throw new HttpError(400, MESSAGE_TOO_LONG)
        }
        return selection
    }

    // Sends only the selected context, never the stored history directly.
    const generateAnswer = (messages: readonly LlmMessage[]): Promise<LlmResponse> =>
        llm.generate({
            systemPrompt: SYSTEM_PROMPT,
            messages,
            temperature: TEMPERATURE,
            maxOutputTokens: MAX_OUTPUT_TOKENS,
        })

    // Token counts and IDs only: never message content or keys. Called after the
    // turn is saved, and a logging failure must not turn a saved turn into an error.
    const logUsage = (
        conversation: Conversation,
        response: LlmResponse,
        selected: SelectedContext,
    ): void => {
        const actualInputTokens = response.usage?.inputTokens
        try {
            logger.info('LLM usage', {
                // Shortened: enough to correlate log lines, but anyone with the full ID
                // can continue the conversation (there is no authentication yet).
                conversationId: conversation.id.slice(0, 8),
                model: response.model,
                turn: response.usage ?? 'unreported',
                conversation: conversation.usage,
                // Estimated vs. actual input size. The budget is enforced only on the
                // estimate; an actual count above it is recorded here, never retried.
                context: {
                    estimatedInputTokens: selected.estimatedInputTokens,
                    actualInputTokens: actualInputTokens ?? 'unreported',
                    effectiveInputBudget,
                    inputTokenBudget: validatedContextConfig.inputTokenBudget,
                    includedTurns: selected.includedTurns,
                    excludedTurns: selected.excludedTurns,
                    actualExceededInputBudget:
                        actualInputTokens === undefined
                            ? 'unreported'
                            : actualInputTokens > validatedContextConfig.inputTokenBudget,
                },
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
        // No history yet: this only checks that the mandatory context fits.
        const selected = selectInferenceContext([], userMessage)
        const response = await generateAnswer(selected.messages)
        // Models often end with a newline; the chat UI doesn't need it.
        const content = response.text.trim()
        const conversation = conversations.create(
            [userMessage, { role: 'assistant', content }],
            addTurnUsage(EMPTY_CONVERSATION_USAGE, response.usage),
        )
        logUsage(conversation, response, selected)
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
            // Inside the try, so a rejected (too long) message also releases the guard.
            const selected = selectInferenceContext(conversation.messages, userMessage)
            const response = await generateAnswer(selected.messages)
            const content = response.text.trim()
            // Save the whole turn and its usage together, only after success: a
            // failure changes nothing, and each turn's usage is added exactly once.
            // Built from the complete stored history, never from the selected
            // context, so trimming what is sent never deletes anything stored.
            // `conversation` is still current: the in-flight guard blocks other writers.
            const saved = conversations.update(
                conversationId,
                [...conversation.messages, userMessage, { role: 'assistant', content }],
                addTurnUsage(conversation.usage, response.usage),
            )
            logUsage(saved, response, selected)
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
