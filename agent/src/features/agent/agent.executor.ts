import { z } from 'zod'
import { HttpError } from '../../core/errors/http-error'
import type { Logger } from '../../core/logging/logger'
import { LlmError } from '../../integrations/llm/llm.errors'
import type {
    LlmInferenceMessage,
    LlmMessage,
    LlmProvider,
    LlmResponse,
    LlmToolCall,
    LlmToolChoice,
    LlmToolResult,
    TokenUsage,
} from '../../integrations/llm/llm.types'
import { getToolCalls } from '../../integrations/llm/llm.types'
import type { ContextConfig } from '../chat/context.config'
import type { SelectedContext } from '../chat/context.selector'
import { selectContext } from '../chat/context.selector'
import { combineUsage } from '../chat/conversation.usage'
import { executeToolCalls } from '../tools/tool.executor'
import type { ToolRegistry } from '../tools/tool.registry'

// ---- Limits ----

export type AgentLimits = {
    // Inferences per user message, including the final answer.
    readonly maxInferences: number
    // Tool calls actually executed per user message.
    readonly maxToolCalls: number
    // For the whole run. Below the frontend's 60 s request timeout, so a slow run
    // fails here, before the browser gives up on a turn that might still be saved.
    readonly maxDurationMs: number
}

export const DEFAULT_AGENT_LIMITS: AgentLimits = Object.freeze({
    maxInferences: 5,
    maxToolCalls: 10,
    maxDurationMs: 50_000,
})

const agentLimitsSchema = z.object({
    maxInferences: z.int().positive(),
    maxToolCalls: z.int().positive(),
    maxDurationMs: z.int().positive(),
})

// Throws a readable error when the app is built, like parseContextConfig().
export const parseAgentLimits = (input: unknown): AgentLimits => {
    const result = agentLimitsSchema.safeParse(input)
    if (!result.success) {
        throw new Error(`Invalid agent limits:\n${z.prettifyError(result.error)}`)
    }
    return Object.freeze(result.data)
}

// ---- Metrics ----

// Why the run produced its final answer:
// - 'final_answer': the model answered on its own while it could still call tools.
// - the others: the model was made to answer (tool choice 'none') because of that limit.
export type AgentStopReason = 'final_answer' | 'inference_limit' | 'tool_call_limit'

export type InferenceMetrics = {
    readonly toolChoice: LlmToolChoice
    readonly estimatedInputTokens: number
    readonly usage: TokenUsage | 'unreported'
    // 'error': the inference failed, e.g. MAX_TOKENS; its usage is kept if reported.
    readonly outcome: 'final_answer' | 'tool_calls' | 'error'
    // Calls the model asked for in this inference.
    readonly requestedToolCalls: number
    // Of those, how many ran; the rest were rejected for exceeding the limit.
    readonly executedToolCalls: number
    // Of the executed calls, how many returned an error result.
    readonly failedToolCalls: number
}

export type AgentMetrics = {
    readonly inferences: number
    // Inferences that asked for tool calls (whether executed or rejected).
    readonly toolRounds: number
    readonly requestedToolCalls: number
    readonly executedToolCalls: number
    readonly failedToolCalls: number
    readonly stopReason: AgentStopReason
    readonly perInference: readonly InferenceMetrics[]
}

export type AgentResult = {
    // The inference that produced the final text.
    readonly final: LlmResponse
    // Its selected context.
    readonly selected: SelectedContext
    // Of every inference in this run; undefined if any of them didn't report it.
    readonly usage: TokenUsage | undefined
    readonly metrics: AgentMetrics
}

export type AgentExecutor = {
    // history: the stored conversation (complete turns); never modified.
    run: (history: readonly LlmMessage[], userMessage: LlmMessage) => Promise<AgentResult>
}

type AgentExecutorDeps = {
    llm: LlmProvider
    tools: ToolRegistry
    systemPrompt: string
    temperature: number
    maxOutputTokens: number
    // Already validated by the caller.
    contextConfig: ContextConfig
    limits: AgentLimits
    logger: Logger
}

export const MESSAGE_TOO_LONG =
    'Your message is too long for the assistant to process. Please shorten it and try again.'

const TOOL_CALL_LIMIT_MESSAGE =
    'Not executed: these calls would exceed the tool call limit. Answer with the information you already have.'

// A bounded tool-calling loop for one user message. Provider-independent and
// stateless between runs: everything it creates (tool calls, results, metrics)
// lives in run() and is never stored.
export const createAgentExecutor = ({
    llm,
    tools,
    systemPrompt,
    temperature,
    maxOutputTokens,
    contextConfig,
    limits,
    logger,
}: AgentExecutorDeps): AgentExecutor => {
    const toolDefinitions = tools.definitions()

    const run = async (
        history: readonly LlmMessage[],
        userMessage: LlmMessage,
    ): Promise<AgentResult> => {
        // One deadline for the whole run; also passed to every inference.
        const deadline = AbortSignal.timeout(limits.maxDurationMs)
        const checkDeadline = (): void => {
            if (deadline.aborted) throw new LlmError({ kind: 'timeout', retryable: true })
        }

        // This run's tool calls and results, in order. Sent with every later
        // inference, always together and never trimmed.
        const continuation: LlmInferenceMessage[] = []
        const perInference: InferenceMetrics[] = []
        let executedToolCalls = 0
        // Set when a batch was rejected: the next inference must answer.
        let forcedBy: AgentStopReason | undefined

        try {
            for (;;) {
                checkDeadline()
                const isLastInference = perInference.length + 1 === limits.maxInferences
                const stopReason: AgentStopReason | undefined = isLastInference
                    ? 'inference_limit'
                    : executedToolCalls >= limits.maxToolCalls
                      ? 'tool_call_limit'
                      : forcedBy
                const toolChoice: LlmToolChoice = stopReason === undefined ? 'auto' : 'none'

                // Recalculated every time: the continuation grows, so older turns may
                // have to go. Tool choice doesn't change the size of the request.
                const selected = selectContext({
                    history,
                    systemPrompt,
                    userMessage,
                    tools: toolDefinitions,
                    continuation,
                    config: contextConfig,
                })
                if (!selected.fits) {
                    // Before any tool call only the user's message can be too long; after,
                    // it is this run's tool calls and results, not the user's fault.
                    throw continuation.length === 0
                        ? new HttpError(400, MESSAGE_TOO_LONG)
                        : new LlmError({ kind: 'context_limit', retryable: false })
                }

                let response: LlmResponse
                try {
                    response = await llm.generate({
                        systemPrompt,
                        messages: selected.messages,
                        temperature,
                        maxOutputTokens,
                        signal: deadline,
                        // Without registered tools, the request is exactly as before Stage 6.
                        ...(toolDefinitions.length > 0 && { tools: toolDefinitions, toolChoice }),
                    })
                } catch (error) {
                    // A rejected answer still consumed tokens: keep its usage.
                    if (error instanceof LlmError && error.inference !== undefined) {
                        perInference.push({
                            ...inferenceMetrics(toolChoice, selected, error.inference.usage),
                            outcome: 'error',
                        })
                    }
                    throw error
                }

                const toolCallMessage = response.toolCallMessage
                const calls = toolCallMessage === undefined ? [] : getToolCalls(toolCallMessage)
                // Tools were disabled for this inference, so its tool calls can't be used.
                const unexpected = calls.length > 0 && toolChoice === 'none'
                // All or nothing: a partly executed batch would be harder for the model
                // to interpret. Every call still gets a matching result.
                const rejected =
                    !unexpected && calls.length > limits.maxToolCalls - executedToolCalls
                // Recorded before anything else can fail, so its usage is never lost.
                const metricsIndex =
                    perInference.push({
                        ...inferenceMetrics(toolChoice, selected, response.usage),
                        outcome:
                            toolCallMessage === undefined
                                ? 'final_answer'
                                : unexpected
                                  ? 'error'
                                  : 'tool_calls',
                        requestedToolCalls: calls.length,
                        executedToolCalls: unexpected || rejected ? 0 : calls.length,
                    }) - 1
                // Every inference before this one asked for tools too (otherwise the run
                // would have ended), so the tool round has the same number.
                const position = { inference: metricsIndex + 1, toolRound: metricsIndex + 1 }
                for (const call of calls) {
                    logDebug('Tool call requested', {
                        ...position,
                        toolCallId: call.id,
                        name: call.name,
                        arguments: call.arguments,
                    })
                }
                const logResult = (
                    toolCallId: string,
                    name: string,
                    status: 'success' | 'failed' | 'rejected',
                    details: Readonly<Record<string, unknown>>,
                ): void => {
                    logDebug('Tool call result', {
                        ...position,
                        toolCallId,
                        name,
                        status,
                        ...details,
                    })
                }
                // After the inference, and before any tool runs.
                checkDeadline()

                if (toolCallMessage === undefined) {
                    return {
                        final: response,
                        selected,
                        usage: combineUsage(perInference.map(reportedUsage)),
                        metrics: toMetrics(perInference, stopReason ?? 'final_answer'),
                    }
                }
                if (unexpected) {
                    for (const call of calls) {
                        logResult(call.id, call.name, 'rejected', {
                            error: { code: 'unexpected_tool_call' },
                        })
                    }
                    throw new LlmError({
                        kind: 'incomplete',
                        retryable: false,
                        reason: 'UNEXPECTED_TOOL_CALL',
                        inference: { model: response.model, usage: response.usage },
                    })
                }

                let results: LlmToolResult[]
                if (rejected) {
                    results = calls.map(rejectedResult)
                    for (const { toolCallId, name, output } of results) {
                        logResult(toolCallId, name, 'rejected', output)
                    }
                    forcedBy = 'tool_call_limit'
                } else {
                    results = await executeToolCalls(
                        tools,
                        calls,
                        ({ toolCallId, name, output }, durationMs) => {
                            const status = 'error' in output ? 'failed' : 'success'
                            logResult(toolCallId, name, status, { ...output, durationMs })
                        },
                        deadline,
                    )
                    executedToolCalls += calls.length
                    perInference[metricsIndex] = {
                        ...perInference[metricsIndex],
                        failedToolCalls: results.filter((result) => 'error' in result.output)
                            .length,
                    }
                    checkDeadline()
                }
                // Kept exactly as returned, so providerState (thought signatures, call
                // ids, part order) reaches every later inference.
                continuation.push(toolCallMessage, { role: 'tool', results })
            }
        } catch (error) {
            logUnsavedUsage(perInference)
            throw error
        }
    }

    // Only named fields are ever passed here, never a whole message: that would
    // include providerState (thought signatures).
    const logDebug = (message: string, details: Readonly<Record<string, unknown>>): void => {
        try {
            logger.debug?.(message, details)
        } catch {
            // Ignored on purpose: logging must not change the run.
        }
    }

    // The tokens of a failed run were consumed, but its turn won't be saved, so
    // they never reach the conversation's totals: they are logged instead.
    const logUnsavedUsage = (perInference: readonly InferenceMetrics[]): void => {
        if (perInference.length === 0) return
        try {
            logger.info('LLM usage of an unsaved turn', {
                usage: combineUsage(perInference.map(reportedUsage)) ?? 'unreported',
                perInference,
            })
        } catch {
            // Ignored on purpose: the original error must reach the caller.
        }
    }

    return { run }
}

const inferenceMetrics = (
    toolChoice: LlmToolChoice,
    selected: SelectedContext,
    usage: TokenUsage | undefined,
): Omit<InferenceMetrics, 'outcome'> => ({
    toolChoice,
    estimatedInputTokens: selected.estimatedInputTokens,
    usage: usage ?? 'unreported',
    requestedToolCalls: 0,
    executedToolCalls: 0,
    failedToolCalls: 0,
})

const reportedUsage = (metrics: InferenceMetrics): TokenUsage | undefined =>
    metrics.usage === 'unreported' ? undefined : metrics.usage

const rejectedResult = (call: LlmToolCall): LlmToolResult => ({
    toolCallId: call.id,
    name: call.name,
    output: { error: { code: 'tool_call_limit', message: TOOL_CALL_LIMIT_MESSAGE } },
})

const toMetrics = (
    perInference: readonly InferenceMetrics[],
    stopReason: AgentStopReason,
): AgentMetrics => {
    const sum = (key: 'requestedToolCalls' | 'executedToolCalls' | 'failedToolCalls'): number =>
        perInference.reduce((total, metrics) => total + metrics[key], 0)
    return {
        inferences: perInference.length,
        toolRounds: perInference.filter((metrics) => metrics.outcome === 'tool_calls').length,
        requestedToolCalls: sum('requestedToolCalls'),
        executedToolCalls: sum('executedToolCalls'),
        failedToolCalls: sum('failedToolCalls'),
        stopReason,
        perInference,
    }
}
