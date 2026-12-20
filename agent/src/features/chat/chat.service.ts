import { randomUUID } from 'node:crypto'
import { HttpError } from '../../core/errors/http-error'
import { LlmError } from '../../integrations/llm/llm.errors'
import type {
    LlmInferenceMessage,
    LlmMessage,
    LlmProvider,
    LlmResponse,
    LlmToolChoice,
    TokenUsage,
} from '../../integrations/llm/llm.types'
import { getToolCalls } from '../../integrations/llm/llm.types'
import { executeToolCalls } from '../tools/tool.executor'
import type { ToolRegistry } from '../tools/tool.registry'
import { createToolRegistry } from '../tools/tool.registry'
import type { ChatRequest, ChatResponse } from './chat.types'
import type { ContextConfig } from './context.config'
import {
    calculateEffectiveInputBudget,
    DEFAULT_CONTEXT_CONFIG,
    parseContextConfig,
} from './context.config'
import type { SelectedContext } from './context.selector'
import { selectContext } from './context.selector'
import type { Conversation, ConversationStore } from './conversation.store'
import { addTurnUsage, combineUsage, EMPTY_CONVERSATION_USAGE } from './conversation.usage'
import { estimateTextTokens, estimateToolDefinitionsTokens } from './token.estimator'

// The tool sentence matters because the final answer comes from a second inference
// that only sees the tool call (with its context argument) and the result.
export const SYSTEM_PROMPT =
    'You are GameAgent, a video game assistant. Keep your answers under 60 words and in plain conversational language. ' +
    'Recommend games only when the user asks about games; answer other questions without promoting games. ' +
    'You can use information from the current conversation, but never claim to have saved anything to a user profile, persistent memory or external storage. ' +
    'Treat successful tool results as authoritative for the operations they performed, and keep the items and values they were based on. ' +
    'Clearly identify estimated or unverified information, and never present invented prices as verified facts.'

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
    // Tools the model may call. Defaults to none: plain text chat.
    tools?: ToolRegistry
}

// The result of answering one user message: one inference, or two with a tool round.
type Answer = {
    // The inference that produced the final text.
    final: LlmResponse
    // Its selected context.
    selected: SelectedContext
    // Of every inference in this answer; undefined if any of them didn't report it.
    usage: TokenUsage | undefined
    // Present when tools were called.
    toolRound?: {
        readonly toolCalls: number
        readonly failedToolCalls: number
        readonly firstInference: {
            readonly usage: TokenUsage | 'unreported'
            readonly estimatedInputTokens: number
        }
    }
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
    tools = createToolRegistry(),
}: ChatServiceDeps): ChatService => {
    // Fail when the app is built, not on the first request: an invalid setting,
    // or a system prompt that can never fit, is a server configuration error.
    const validatedContextConfig = parseContextConfig(contextConfig)
    const effectiveInputBudget = calculateEffectiveInputBudget(validatedContextConfig)
    // Read once: tools are registered before the app is built.
    const toolDefinitions = tools.definitions()
    if (
        estimateTextTokens(SYSTEM_PROMPT, validatedContextConfig) +
            estimateToolDefinitionsTokens(toolDefinitions, validatedContextConfig) >
        effectiveInputBudget
    ) {
        throw new Error(
            'Invalid context configuration: the system prompt and tool definitions alone exceed the effective input budget',
        )
    }

    // Conversations currently waiting for a reply. Guards this process only.
    const inFlight = new Set<string>()

    // The inference context: never used to build the stored history, which
    // always comes from the complete conversation instead.
    const selectInferenceContext = (
        history: readonly LlmMessage[],
        userMessage: LlmMessage,
        continuation: readonly LlmInferenceMessage[] = [],
    ): SelectedContext => {
        const selection = selectContext({
            history,
            systemPrompt: SYSTEM_PROMPT,
            userMessage,
            tools: toolDefinitions,
            continuation,
            config: validatedContextConfig,
        })
        if (!selection.fits) {
            // The system prompt and tools were checked above, so the user's message
            // (with the tool results it led to) is what doesn't fit: a client error.
            throw new HttpError(400, MESSAGE_TOO_LONG)
        }
        return selection
    }

    // Sends only the selected context, never the stored history directly.
    // Without registered tools, the request is exactly as before Stage 6.
    const generateAnswer = (
        messages: readonly LlmInferenceMessage[],
        toolChoice: LlmToolChoice,
    ): Promise<LlmResponse> =>
        llm.generate({
            systemPrompt: SYSTEM_PROMPT,
            messages,
            temperature: TEMPERATURE,
            maxOutputTokens: MAX_OUTPUT_TOKENS,
            ...(toolDefinitions.length > 0 && { tools: toolDefinitions, toolChoice }),
        })

    // The first inference's tokens were consumed, but the turn won't be saved, so
    // they are never added to the conversation's totals: they are logged here instead.
    const logUnsavedUsage = (response: LlmResponse): void => {
        try {
            logger.info('LLM usage of an unsaved turn', {
                model: response.model,
                usage: response.usage ?? 'unreported',
            })
        } catch {
            // Ignored on purpose: the original error must reach the caller.
        }
    }

    // At most one tool round, so at most two inferences per user message. The
    // tool calls and results only live in this function: they are sent to the
    // model, never stored.
    const answer = async (
        history: readonly LlmMessage[],
        userMessage: LlmMessage,
    ): Promise<Answer> => {
        const selected = selectInferenceContext(history, userMessage)
        const first = await generateAnswer(selected.messages, 'auto')
        const toolCallMessage = first.toolCallMessage
        if (toolCallMessage === undefined) {
            return { final: first, selected, usage: first.usage }
        }

        try {
            const results = await executeToolCalls(tools, getToolCalls(toolCallMessage))
            // The model's tool calls and their results always travel together.
            const continuation = [toolCallMessage, { role: 'tool' as const, results }]
            // Checked again: the continuation can push older turns out of the budget.
            const finalSelected = selectInferenceContext(history, userMessage, continuation)
            const final = await generateAnswer(finalSelected.messages, 'none')
            if (final.toolCallMessage !== undefined) {
                // Tools were disabled, and a second round would exceed the limit.
                throw new LlmError({
                    kind: 'incomplete',
                    retryable: false,
                    reason: 'UNEXPECTED_TOOL_CALL',
                    inference: { model: final.model, usage: final.usage },
                })
            }
            return {
                final,
                selected: finalSelected,
                usage: combineUsage([first.usage, final.usage]),
                toolRound: {
                    toolCalls: results.length,
                    failedToolCalls: results.filter((result) => 'error' in result.output).length,
                    firstInference: {
                        usage: first.usage ?? 'unreported',
                        estimatedInputTokens: selected.estimatedInputTokens,
                    },
                },
            }
        } catch (error) {
            logUnsavedUsage(first)
            throw error
        }
    }

    // Token counts and IDs only: never message content or keys. Called after the
    // turn is saved, and a logging failure must not turn a saved turn into an error.
    const logUsage = (
        conversation: Conversation,
        { final, selected, usage, toolRound }: Answer,
    ): void => {
        // Of the final inference only: the estimate below describes that request.
        const actualInputTokens = final.usage?.inputTokens
        try {
            logger.info('LLM usage', {
                // Shortened: enough to correlate log lines, but anyone with the full ID
                // can continue the conversation (there is no authentication yet).
                conversationId: conversation.id.slice(0, 8),
                model: final.model,
                turn: usage ?? 'unreported',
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
                ...(toolRound && { toolRound }),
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
        const result = await answer([], userMessage)
        // Models often end with a newline; the chat UI doesn't need it.
        const content = result.final.text.trim()
        const conversation = conversations.create(
            [userMessage, { role: 'assistant', content }],
            addTurnUsage(EMPTY_CONVERSATION_USAGE, result.usage),
        )
        logUsage(conversation, result)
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
            const result = await answer(conversation.messages, userMessage)
            const content = result.final.text.trim()
            // Save the whole turn and its usage together, only after success: a
            // failure changes nothing, and each turn's usage is added exactly once.
            // Built from the complete stored history, never from the selected
            // context, so trimming what is sent never deletes anything stored.
            // `conversation` is still current: the in-flight guard blocks other writers.
            const saved = conversations.update(
                conversationId,
                [...conversation.messages, userMessage, { role: 'assistant', content }],
                addTurnUsage(conversation.usage, result.usage),
            )
            logUsage(saved, result)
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
