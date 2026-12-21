import { randomUUID } from 'node:crypto'
import { HttpError } from '../../core/errors/http-error'
import type { Logger } from '../../core/logging/logger'
import { createLogger } from '../../core/logging/logger'
import type { LlmMessage, LlmProvider } from '../../integrations/llm/llm.types'
import type { AgentLimits, AgentResult } from '../agent/agent.executor'
import {
    createAgentExecutor,
    DEFAULT_AGENT_LIMITS,
    parseAgentLimits,
} from '../agent/agent.executor'
import type { ToolRegistry } from '../tools/tool.registry'
import { createToolRegistry } from '../tools/tool.registry'
import type { ChatRequest, ChatResponse } from './chat.types'
import type { ContextConfig } from './context.config'
import {
    calculateEffectiveInputBudget,
    DEFAULT_CONTEXT_CONFIG,
    parseContextConfig,
} from './context.config'
import type { Conversation, ConversationStore } from './conversation.store'
import { addTurnUsage, EMPTY_CONVERSATION_USAGE } from './conversation.usage'
import { estimateTextTokens, estimateToolDefinitionsTokens } from './token.estimator'

// Kept here for existing imports; the agent executor raises it.
export { MESSAGE_TOO_LONG } from '../agent/agent.executor'

// The tool sentence matters because each inference after a tool call only sees the
// tool calls (with their context argument) and the results, not earlier reasoning.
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

type ChatServiceDeps = {
    llm: LlmProvider
    conversations: ConversationStore
    logger?: Logger
    // Defaults to DEFAULT_CONTEXT_CONFIG; tests pass smaller budgets.
    contextConfig?: ContextConfig
    // Tools the model may call. Defaults to none: plain text chat.
    tools?: ToolRegistry
    // Defaults to DEFAULT_AGENT_LIMITS; tests pass smaller ones.
    agentLimits?: AgentLimits
}

// The backend owns conversation history: clients send only the conversation ID
// and their latest message. The full history is always stored, but only the
// newest turns that fit the input budget are sent to the stateless LLM.
export const createChatService = ({
    llm,
    conversations,
    logger = createLogger('info'),
    contextConfig = DEFAULT_CONTEXT_CONFIG,
    tools = createToolRegistry(),
    agentLimits = DEFAULT_AGENT_LIMITS,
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

    // Runs the model (and any tools) for one user message. It never sees storage:
    // it gets the stored history and returns the final answer and its usage.
    const agent = createAgentExecutor({
        llm,
        tools,
        systemPrompt: SYSTEM_PROMPT,
        temperature: TEMPERATURE,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        contextConfig: validatedContextConfig,
        limits: parseAgentLimits(agentLimits),
        logger,
    })

    // Token counts and IDs only: never message content or keys. Called after the
    // turn is saved, and a logging failure must not turn a saved turn into an error.
    const logUsage = (
        conversation: Conversation,
        { final, selected, usage, metrics }: AgentResult,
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
                // Only when tools were requested, so text-only logs stay as before.
                ...(metrics.toolRounds > 0 && { agent: metrics }),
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
        const result = await agent.run([], userMessage)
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
            const result = await agent.run(conversation.messages, userMessage)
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
