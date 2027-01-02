import type { Runtime } from '@langchain/langgraph'
import { END, START, StateGraph } from '@langchain/langgraph'
import { z } from 'zod'
import { HttpError } from '../../core/errors/http-error'
import type { Logger } from '../../core/logging/logger'
import { LlmError } from '../../integrations/llm/llm.errors'
import type {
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
import { agentGraphState } from './agent.state'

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

type AgentGraphState = typeof agentGraphState.State
type AgentGraphUpdate = typeof agentGraphState.Update

// Request-scoped values that are not state: passed to every node by reference.
const agentRunContextSchema = z.object({ deadline: z.custom<AbortSignal>() })
type AgentRunContext = z.infer<typeof agentRunContextSchema>

// A bounded tool-calling loop for one user message, as a LangGraph graph with two
// nodes: callLlm (policy, context selection, inference, metrics) and
// executeTools (one batch). Provider-independent and stateless between runs:
// each run() starts with fresh graph state and its own deadline, never stored.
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

    const callLlm = async (
        state: AgentGraphState,
        runtime: Runtime<AgentRunContext>,
    ): Promise<AgentGraphUpdate> => {
        const deadline = deadlineOf(runtime)
        // Grows with this inference's metrics, so a failure logs them too.
        let perInference = state.perInference
        try {
            checkDeadline(deadline)
            const isLastInference = perInference.length + 1 === limits.maxInferences
            const forcedBy = isLastInference
                ? 'inference_limit'
                : countExecutedToolCalls(perInference) >= limits.maxToolCalls
                  ? 'tool_call_limit'
                  : state.forcedBy
            const toolChoice: LlmToolChoice = forcedBy === undefined ? 'auto' : 'none'

            // Recalculated every time: the continuation grows, so older turns may
            // have to go. Tool choice doesn't change the size of the request.
            const selected = selectContext({
                history: state.history,
                systemPrompt,
                userMessage: state.userMessage,
                tools: toolDefinitions,
                continuation: state.continuation,
                config: contextConfig,
            })
            if (!selected.fits) {
                // Before any tool call only the user's message can be too long; after,
                // it is this run's tool calls and results, not the user's fault.
                throw state.continuation.length === 0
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
                    perInference = [
                        ...perInference,
                        {
                            ...inferenceMetrics(toolChoice, selected, error.inference.usage),
                            outcome: 'error',
                        },
                    ]
                }
                throw error
            }

            const toolCallMessage = response.toolCallMessage
            const calls = toolCallMessage === undefined ? [] : getToolCalls(toolCallMessage)
            // Tools were disabled for this inference, so its tool calls can't be used.
            const unexpected = calls.length > 0 && toolChoice === 'none'
            // Recorded before anything else can fail, so its usage is never lost.
            // executeTools sets the executed and failed calls.
            perInference = [
                ...perInference,
                {
                    ...inferenceMetrics(toolChoice, selected, response.usage),
                    outcome:
                        toolCallMessage === undefined
                            ? 'final_answer'
                            : unexpected
                              ? 'error'
                              : 'tool_calls',
                    requestedToolCalls: calls.length,
                },
            ]
            const position = positionOf(perInference)
            for (const call of calls) {
                logDebug('Tool call requested', {
                    ...position,
                    toolCallId: call.id,
                    name: call.name,
                    arguments: call.arguments,
                })
            }
            // After the inference, and before any tool runs.
            checkDeadline(deadline)

            if (toolCallMessage === undefined) {
                return { perInference, forcedBy, answer: { final: response, selected } }
            }
            if (unexpected) {
                for (const call of calls) {
                    logResult(position, call.id, call.name, 'rejected', {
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
            // Kept exactly as returned, so providerState (thought signatures, call
            // ids, part order) reaches every later inference.
            return {
                perInference,
                forcedBy,
                continuation: [...state.continuation, toolCallMessage],
            }
        } catch (error) {
            logUnsavedUsage(perInference)
            throw error
        }
    }

    // Runs the batch of the tool-call message that callLlm just appended, or
    // rejects all of it, and appends the results.
    const executeTools = async (
        state: AgentGraphState,
        runtime: Runtime<AgentRunContext>,
    ): Promise<AgentGraphUpdate> => {
        const deadline = deadlineOf(runtime)
        let perInference = state.perInference
        try {
            const toolCallMessage = state.continuation.at(-1)
            if (toolCallMessage === undefined || !('parts' in toolCallMessage)) {
                throw new Error('executeTools needs a tool-call message last in the continuation')
            }
            const calls = getToolCalls(toolCallMessage)
            const position = positionOf(perInference)
            const appendResults = (results: LlmToolResult[]): AgentGraphState['continuation'] => [
                ...state.continuation,
                { role: 'tool', results },
            ]

            // The current inference has no executed calls yet, so this counts only
            // earlier rounds. All or nothing: a partly executed batch would be harder
            // for the model to interpret. Every call still gets a matching result.
            if (calls.length > limits.maxToolCalls - countExecutedToolCalls(perInference)) {
                const results = calls.map(rejectedResult)
                for (const { toolCallId, name, output } of results) {
                    logResult(position, toolCallId, name, 'rejected', output)
                }
                return { forcedBy: 'tool_call_limit', continuation: appendResults(results) }
            }

            perInference = withLatestMetrics(perInference, { executedToolCalls: calls.length })
            const results = await executeToolCalls(
                tools,
                calls,
                ({ toolCallId, name, output }, durationMs) => {
                    const status = 'error' in output ? 'failed' : 'success'
                    logResult(position, toolCallId, name, status, { ...output, durationMs })
                },
                deadline,
            )
            perInference = withLatestMetrics(perInference, {
                failedToolCalls: results.filter((result) => 'error' in result.output).length,
            })
            checkDeadline(deadline)
            return { perInference, continuation: appendResults(results) }
        } catch (error) {
            logUnsavedUsage(perInference)
            throw error
        }
    }

    const graph = new StateGraph(agentGraphState, agentRunContextSchema)
        .addNode('callLlm', callLlm)
        .addNode('executeTools', executeTools)
        .addEdge(START, 'callLlm')
        .addConditionalEdges(
            'callLlm',
            (state) => (state.answer === undefined ? 'executeTools' : END),
            ['executeTools', END],
        )
        .addEdge('executeTools', 'callLlm')
        .compile()
    // A safety net only: callLlm's limits end every run first. The longest run has
    // maxInferences callLlm steps and an executeTools step between each two, and
    // LangGraph counts the input as a step too, so it needs exactly this limit.
    const recursionLimit = 2 * limits.maxInferences

    const run = async (
        history: readonly LlmMessage[],
        userMessage: LlmMessage,
    ): Promise<AgentResult> => {
        const { answer, perInference, forcedBy } = await graph.invoke(
            { history, userMessage, continuation: [], perInference: [] },
            {
                // One deadline for the whole run; also passed to every inference and tool.
                context: { deadline: AbortSignal.timeout(limits.maxDurationMs) },
                recursionLimit,
            },
        )
        if (answer === undefined) throw new Error('The agent graph ended without an answer')
        return {
            ...answer,
            usage: combineUsage(perInference.map(reportedUsage)),
            metrics: toMetrics(perInference, forcedBy ?? 'final_answer'),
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

    const logResult = (
        position: ToolCallPosition,
        toolCallId: string,
        name: string,
        status: 'success' | 'failed' | 'rejected',
        details: Readonly<Record<string, unknown>>,
    ): void => {
        logDebug('Tool call result', { ...position, toolCallId, name, status, ...details })
    }

    // The tokens of a failed run were consumed, but its turn won't be saved, so
    // they never reach the conversation's totals: they are logged instead, once,
    // by the node that failed.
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

// Always set by run(): a missing deadline is a bug, never a run without one.
const deadlineOf = (runtime: Runtime<AgentRunContext>): AbortSignal => {
    const deadline = runtime.context?.deadline
    if (deadline === undefined) throw new Error('The agent graph was invoked without a deadline')
    return deadline
}

const checkDeadline = (deadline: AbortSignal): void => {
    if (deadline.aborted) throw new LlmError({ kind: 'timeout', retryable: true })
}

const countExecutedToolCalls = (perInference: readonly InferenceMetrics[]): number =>
    perInference.reduce((total, metrics) => total + metrics.executedToolCalls, 0)

type ToolCallPosition = { readonly inference: number; readonly toolRound: number }

// Every inference before the latest asked for tools too (otherwise the run would
// have ended), so the tool round has the same number.
const positionOf = (perInference: readonly InferenceMetrics[]): ToolCallPosition => ({
    inference: perInference.length,
    toolRound: perInference.length,
})

const withLatestMetrics = (
    perInference: readonly InferenceMetrics[],
    update: Partial<Pick<InferenceMetrics, 'executedToolCalls' | 'failedToolCalls'>>,
): InferenceMetrics[] =>
    perInference.map((metrics, index) =>
        index === perInference.length - 1 ? { ...metrics, ...update } : metrics,
    )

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
