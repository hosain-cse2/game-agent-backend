import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { HttpError } from '../../core/errors/http-error'
import { LlmError } from '../../integrations/llm/llm.errors'
import type {
    LlmMessage,
    LlmProvider,
    LlmRequest,
    LlmResponse,
    LlmToolCall,
    LlmToolResultMessage,
    TokenUsage,
} from '../../integrations/llm/llm.types'
import type { ContextConfig } from '../chat/context.config'
import { estimateToolDefinitionsTokens } from '../chat/token.estimator'
import { calculatorTool } from '../tools/calculator.tool'
import type { ExternalTool } from '../tools/tool.registry'
import { createToolRegistry, ToolError } from '../tools/tool.registry'
import type { AgentLimits } from './agent.executor'
import {
    createAgentExecutor,
    DEFAULT_AGENT_LIMITS,
    MESSAGE_TOO_LONG,
    parseAgentLimits,
} from './agent.executor'

// 1 character = 1 estimated token, no overhead, no margin.
const exact = (inputTokenBudget: number): ContextConfig => ({
    inputTokenBudget,
    charactersPerToken: 1,
    messageOverheadTokens: 0,
    safetyMargin: 0,
})
const SYSTEM_PROMPT = 'System.'

const tokens = (input: number, output: number, total: number): TokenUsage => ({
    inputTokens: input,
    outputTokens: output,
    totalTokens: total,
})
const text = (content: string, usage?: TokenUsage): LlmResponse => ({
    text: content,
    model: 'fake-model',
    usage,
})
const calc = (id: string, ...numbers: number[]): LlmToolCall => ({
    id,
    name: 'calculate',
    arguments: { context: `Add ${numbers.join(', ')}`, operation: 'add', numbers },
})
const toolCalls = (calls: LlmToolCall[], usage?: TokenUsage): LlmResponse => ({
    text: '',
    model: 'fake-model',
    usage,
    toolCallMessage: {
        role: 'assistant',
        parts: calls.map((toolCall) => ({ type: 'tool_call', toolCall })),
        // Opaque: must come back unchanged, e.g. Gemini's thought signatures.
        providerState: { signature: calls.map((call) => call.id).join('+') },
    },
})
const user = (content: string): LlmMessage => ({ role: 'user', content })

type Step = LlmResponse | Error | ((request: LlmRequest) => Promise<LlmResponse>)

const setup = ({
    limits = {},
    budget = 100_000,
    withTools = true,
    debugFails = false,
    externalTools = [],
}: {
    limits?: Partial<AgentLimits>
    budget?: number
    withTools?: boolean
    debugFails?: boolean
    externalTools?: readonly ExternalTool[]
} = {}) => {
    const requests: LlmRequest[] = []
    const queue: Step[] = []
    const llm: LlmProvider = {
        generate: (request) => {
            requests.push(request)
            const next = queue.shift()
            if (next === undefined) return Promise.reject(new Error('Unexpected LLM call'))
            if (typeof next === 'function') return next(request)
            return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
        },
    }
    const executed: string[] = []
    const tools = createToolRegistry()
    if (withTools) {
        // The real calculator, recording what it was asked to compute.
        tools.register(
            tool(
                (input) => {
                    executed.push(input.numbers.join('+'))
                    return calculatorTool.invoke(input)
                },
                {
                    name: calculatorTool.name,
                    description: calculatorTool.description,
                    schema: calculatorTool.schema,
                },
            ),
        )
        tools.register(
            tool(({ size }) => 'x'.repeat(size), {
                name: 'big',
                description: 'Returns a long text.',
                schema: z.object({ size: z.int() }),
            }),
        )
        tools.register(
            tool(
                () => {
                    throw new ToolError('Service unavailable')
                },
                { name: 'fail', description: 'Always fails.', schema: z.object({}) },
            ),
        )
        tools.register(
            tool(
                async ({ ms }) => {
                    await new Promise((resolve) => setTimeout(resolve, ms))
                    return 'done'
                },
                { name: 'slow', description: 'Takes a while.', schema: z.object({ ms: z.int() }) },
            ),
        )
    }
    for (const externalTool of externalTools) tools.registerExternal(externalTool)
    const logs: unknown[][] = []
    const debugLogs: [string, Readonly<Record<string, unknown>>][] = []
    const agent = createAgentExecutor({
        llm,
        tools,
        systemPrompt: SYSTEM_PROMPT,
        temperature: 1,
        maxOutputTokens: 100,
        contextConfig: exact(budget),
        limits: { ...DEFAULT_AGENT_LIMITS, ...limits },
        logger: {
            info: (...args: unknown[]) => void logs.push(args),
            debug: (message, details) => {
                debugLogs.push([message, details])
                if (debugFails) throw new Error('Logging failed')
            },
        },
    })
    const toolTokens = estimateToolDefinitionsTokens(tools.definitions(), exact(1))
    return { agent, requests, queue, executed, logs, debugLogs, toolTokens }
}

const lastToolResults = (request: LlmRequest): LlmToolResultMessage => {
    const message = request.messages.at(-1)
    assert.ok(message && message.role === 'tool')
    return message
}
const unsavedLogs = (logs: unknown[][]) =>
    logs.filter((log) => log[0] === 'LLM usage of an unsaved turn')
const unsavedLog = (logs: unknown[][]) => {
    const entry = logs.find((log) => log[0] === 'LLM usage of an unsaved turn')
    return entry?.[1] as { usage: unknown; perInference: { outcome: string }[] } | undefined
}
const isLlmError = (kind: string) => (error: unknown) =>
    error instanceof LlmError && error.kind === kind

describe('parseAgentLimits', () => {
    it('accepts the defaults', () => {
        assert.deepEqual(parseAgentLimits(DEFAULT_AGENT_LIMITS), {
            maxInferences: 5,
            maxToolCalls: 10,
            maxDurationMs: 50_000,
        })
    })

    it('rejects non-positive or fractional limits', () => {
        for (const invalid of [
            { ...DEFAULT_AGENT_LIMITS, maxInferences: 0 },
            { ...DEFAULT_AGENT_LIMITS, maxToolCalls: 0 },
            { ...DEFAULT_AGENT_LIMITS, maxDurationMs: 1.5 },
        ]) {
            assert.throws(() => parseAgentLimits(invalid), /Invalid agent limits/)
        }
    })
})

describe('createAgentExecutor', () => {
    describe('loop', () => {
        it('answers plain chat with one inference and no tool fields', async () => {
            const { agent, requests, queue } = setup({ withTools: false })
            queue.push(text('Hello!', tokens(5, 1, 6)))

            const result = await agent.run([], user('Hi'))

            assert.equal(result.final.text, 'Hello!')
            assert.deepEqual(result.usage, tokens(5, 1, 6))
            assert.equal(requests.length, 1)
            assert.equal('tools' in requests[0], false)
            assert.equal('toolChoice' in requests[0], false)
            assert.ok(requests[0].signal instanceof AbortSignal)
            assert.equal(result.metrics.stopReason, 'final_answer')
            assert.equal(result.metrics.toolRounds, 0)
        })

        it('runs dependent tool rounds, sending every earlier call and result each time', async () => {
            const { agent, requests, queue, executed } = setup()
            const first = toolCalls([calc('c1', 2, 3)])
            const second = toolCalls([calc('c2', 5, 10)]) // uses the first result
            queue.push(first, second, text('The total is 15.'))

            const result = await agent.run([], user('Add 2 and 3, then add 10'))

            assert.equal(result.final.text, 'The total is 15.')
            assert.deepEqual(executed, ['2+3', '5+10'])
            assert.deepEqual(
                requests.map((request) => request.toolChoice),
                ['auto', 'auto', 'auto'],
            )
            const finalMessages = requests[2].messages
            assert.equal(finalMessages.length, 5) // user, call, result, call, result
            // The same objects, in order: providerState and call ids are untouched.
            assert.equal(finalMessages[1], first.toolCallMessage)
            assert.equal(finalMessages[3], second.toolCallMessage)
            assert.deepEqual(
                [finalMessages[2], finalMessages[4]].map((message) =>
                    message.role === 'tool' ? message.results.map((r) => r.toolCallId) : [],
                ),
                [['c1'], ['c2']],
            )
            // The second request already carried the first round.
            assert.equal(requests[1].messages[1], first.toolCallMessage)
            assert.deepEqual(result.metrics, {
                ...result.metrics,
                inferences: 3,
                toolRounds: 2,
                requestedToolCalls: 2,
                executedToolCalls: 2,
                failedToolCalls: 0,
                stopReason: 'final_answer',
            })
        })

        it('executes several independent calls from one response in order', async () => {
            const { agent, requests, queue, executed } = setup()
            queue.push(toolCalls([calc('a', 1, 1), calc('b', 2, 2), calc('c', 3, 3)]), text('ok'))

            const result = await agent.run([], user('Three sums'))

            assert.deepEqual(executed, ['1+1', '2+2', '3+3'])
            assert.deepEqual(
                lastToolResults(requests[1]).results.map((r) => r.toolCallId),
                ['a', 'b', 'c'],
            )
            assert.equal(result.metrics.toolRounds, 1)
            assert.equal(result.metrics.executedToolCalls, 3)
        })

        it('sends recoverable tool errors back to the model and continues', async () => {
            const { agent, requests, queue } = setup()
            queue.push(
                toolCalls([
                    { id: 'f', name: 'fail', arguments: { context: 'Try it' } },
                    { id: 'u', name: 'unknown', arguments: {} },
                ]),
                text('The service is unavailable.'),
            )

            const result = await agent.run([], user('Do it'))

            assert.deepEqual(
                lastToolResults(requests[1]).results.map((r) =>
                    'error' in r.output ? r.output.error.code : 'ok',
                ),
                ['execution_failed', 'unknown_tool'],
            )
            assert.equal(result.metrics.executedToolCalls, 2)
            assert.equal(result.metrics.failedToolCalls, 2)
            assert.equal(result.metrics.stopReason, 'final_answer')
        })
    })

    describe('limits', () => {
        it('reserves the last permitted inference for the final answer with tool choice none', async () => {
            const { agent, requests, queue } = setup({ limits: { maxInferences: 3 } })
            queue.push(toolCalls([calc('c1', 1, 1)]), toolCalls([calc('c2', 2, 2)]), text('4'))

            const result = await agent.run([], user('Keep going'))

            assert.deepEqual(
                requests.map((request) => request.toolChoice),
                ['auto', 'auto', 'none'],
            )
            // Tools stay declared, so earlier tool calls remain valid context.
            assert.ok(requests[2].tools && requests[2].tools.length > 0)
            assert.equal(result.metrics.stopReason, 'inference_limit')
            assert.equal(result.metrics.inferences, 3)
        })

        it('fails when the model still calls a tool with tool choice none, saving its usage', async () => {
            const { agent, queue, logs } = setup({ limits: { maxInferences: 2 } })
            queue.push(
                toolCalls([calc('c1', 1, 1)], tokens(10, 1, 11)),
                toolCalls([calc('c2', 2, 2)], tokens(20, 2, 22)),
            )

            await assert.rejects(agent.run([], user('Loop')), (error) => {
                assert.ok(error instanceof LlmError)
                assert.equal(error.reason, 'UNEXPECTED_TOOL_CALL')
                assert.deepEqual(error.inference?.usage, tokens(20, 2, 22))
                return true
            })
            const log = unsavedLog(logs)
            assert.deepEqual(log?.usage, tokens(30, 3, 33))
            assert.deepEqual(
                log?.perInference.map((metrics) => metrics.outcome),
                ['tool_calls', 'error'],
            )
        })

        it('uses tool choice none once the tool-call allowance is used up', async () => {
            const { agent, requests, queue } = setup({ limits: { maxToolCalls: 2 } })
            queue.push(toolCalls([calc('a', 1, 1)]), toolCalls([calc('b', 2, 2)]), text('done'))

            const result = await agent.run([], user('Two sums'))

            assert.deepEqual(
                requests.map((request) => request.toolChoice),
                ['auto', 'auto', 'none'],
            )
            assert.equal(result.metrics.stopReason, 'tool_call_limit')
            assert.equal(result.metrics.executedToolCalls, 2)
        })

        it('rejects a whole batch that would exceed the allowance, without executing any of it', async () => {
            const { agent, requests, queue, executed } = setup({ limits: { maxToolCalls: 2 } })
            const batch = toolCalls([calc('a', 1, 1), calc('b', 2, 2), calc('c', 3, 3)])
            queue.push(batch, text('I can only do two calculations.'))

            const result = await agent.run([], user('Three sums'))

            assert.deepEqual(executed, [])
            // Every call gets a matching error result; the call message is kept as is.
            assert.equal(requests[1].messages[1], batch.toolCallMessage)
            assert.deepEqual(
                lastToolResults(requests[1]).results.map((r) => [
                    r.toolCallId,
                    r.name,
                    'error' in r.output && r.output.error.code,
                ]),
                [
                    ['a', 'calculate', 'tool_call_limit'],
                    ['b', 'calculate', 'tool_call_limit'],
                    ['c', 'calculate', 'tool_call_limit'],
                ],
            )
            assert.equal(requests[1].toolChoice, 'none')
            const { perInference, ...totals } = result.metrics
            assert.deepEqual(totals, {
                inferences: 2,
                toolRounds: 1,
                requestedToolCalls: 3,
                executedToolCalls: 0,
                failedToolCalls: 0,
                stopReason: 'tool_call_limit',
            })
            assert.equal(perInference[0].requestedToolCalls, 3)
            assert.equal(perInference[0].executedToolCalls, 0)
        })

        it('counts already executed calls against the allowance for a later batch', async () => {
            const { agent, requests, queue, executed } = setup({ limits: { maxToolCalls: 2 } })
            queue.push(
                toolCalls([calc('a', 1, 1)]),
                toolCalls([calc('b', 2, 2), calc('c', 3, 3)]),
                text('done'),
            )

            const result = await agent.run([], user('Sums'))

            assert.deepEqual(executed, ['1+1'])
            assert.equal(requests[2].toolChoice, 'none')
            assert.equal(result.metrics.requestedToolCalls, 3)
            assert.equal(result.metrics.executedToolCalls, 1)
        })
    })

    describe('deadline', () => {
        it('passes one deadline signal to every inference', async () => {
            const { agent, requests, queue } = setup()
            queue.push(toolCalls([calc('a', 1, 1)]), text('2'))

            await agent.run([], user('1 + 1'))

            assert.ok(requests[0].signal instanceof AbortSignal)
            assert.equal(requests[0].signal, requests[1].signal)
        })

        it('passes the same deadline signal to every tool execution', async () => {
            const toolSignals: AbortSignal[] = []
            const { agent, requests, queue } = setup({
                externalTools: [
                    {
                        name: 'probe',
                        description: 'Records the signal it runs with.',
                        parameters: { type: 'object', properties: {} },
                        execute: (_input, signal) => {
                            toolSignals.push(signal)
                            return Promise.resolve('ok')
                        },
                    },
                ],
            })
            const probe = (id: string): LlmToolCall => ({
                id,
                name: 'probe',
                arguments: { context: 'Probe' },
            })
            queue.push(
                toolCalls([probe('p1'), probe('p2')]),
                toolCalls([probe('p3')]),
                text('Done'),
            )

            await agent.run([], user('Probe'))

            assert.equal(toolSignals.length, 3)
            assert.ok(toolSignals.every((signal) => signal === requests[0].signal))
        })

        it('propagates the deadline to a running inference as a timeout', async () => {
            const { agent, queue, logs } = setup({ limits: { maxDurationMs: 20 } })
            // Like the Gemini provider: fails with a timeout when the signal fires.
            // The fallback timer keeps the event loop alive, as an open request would:
            // AbortSignal.timeout() alone doesn't.
            queue.push(
                (request) =>
                    new Promise((resolve, reject) => {
                        const fallback = setTimeout(() => resolve(text('Never')), 1000)
                        request.signal?.addEventListener('abort', () => {
                            clearTimeout(fallback)
                            reject(new LlmError({ kind: 'timeout', retryable: true }))
                        })
                    }),
            )

            await assert.rejects(agent.run([], user('Slow')), isLlmError('timeout'))
            assert.equal(unsavedLog(logs), undefined) // nothing was reported
        })

        it('stops after a tool that ran past the deadline, without another inference', async () => {
            const { agent, requests, queue, logs } = setup({ limits: { maxDurationMs: 20 } })
            queue.push(
                toolCalls(
                    [{ id: 's', name: 'slow', arguments: { context: 'Wait', ms: 40 } }],
                    tokens(7, 1, 8),
                ),
            )

            await assert.rejects(agent.run([], user('Wait')), isLlmError('timeout'))
            assert.equal(requests.length, 1)
            // The tokens already consumed are still reported, once.
            assert.equal(unsavedLogs(logs).length, 1)
            assert.deepEqual(unsavedLog(logs)?.usage, tokens(7, 1, 8))
        })

        it('checks the deadline after an inference that ignored the signal', async () => {
            const { agent, queue, logs } = setup({ limits: { maxDurationMs: 10 } })
            queue.push(async () => {
                await new Promise((resolve) => setTimeout(resolve, 30))
                return text('Too late', tokens(5, 2, 7))
            })

            await assert.rejects(agent.run([], user('Hi')), isLlmError('timeout'))
            // Its tokens were consumed, so they are reported even though it is discarded.
            assert.deepEqual(unsavedLog(logs)?.usage, tokens(5, 2, 7))
        })
    })

    describe('context', () => {
        it('selects the context again before every inference, dropping older turns first', async () => {
            const message = 'Big please'
            const probe = setup()
            const mandatory = SYSTEM_PROMPT.length + probe.toolTokens + message.length
            const { agent, requests, queue } = setup({ budget: mandatory + 600 })
            const history: readonly LlmMessage[] = Object.freeze([
                user('u'.repeat(200)),
                { role: 'assistant', content: 'a'.repeat(200) },
            ])
            queue.push(
                toolCalls([{ id: 'b', name: 'big', arguments: { context: 'Big', size: 300 } }]),
                text('Here it is'),
            )

            const result = await agent.run(history, user(message))

            assert.equal(requests[0].messages.length, 3) // old turn + message
            assert.equal(requests[1].messages.length, 3) // message + call + result
            assert.deepEqual(requests[1].messages[0], user(message))
            assert.equal(result.selected.excludedTurns, 1)
            assert.equal(history.length, 2) // stored history is never changed
        })

        it('rejects a user message that cannot fit with 400 before any inference', async () => {
            const probe = setup()
            const { agent, requests } = setup({
                budget: SYSTEM_PROMPT.length + probe.toolTokens + 5,
            })

            await assert.rejects(agent.run([], user('far too long')), (error) => {
                assert.ok(error instanceof HttpError)
                assert.equal(error.status, 400)
                assert.equal(error.message, MESSAGE_TOO_LONG)
                return true
            })
            assert.equal(requests.length, 0)
        })

        it('fails with context_limit, not 400, when tool results no longer fit', async () => {
            const message = 'Huge please'
            const probe = setup()
            const { agent, requests, queue, logs } = setup({
                budget: SYSTEM_PROMPT.length + probe.toolTokens + message.length + 500,
            })
            queue.push(
                toolCalls(
                    [{ id: 'h', name: 'big', arguments: { context: 'Huge', size: 1000 } }],
                    tokens(9, 1, 10),
                ),
            )

            await assert.rejects(agent.run([], user(message)), (error) => {
                assert.ok(error instanceof LlmError)
                assert.equal(error.kind, 'context_limit')
                assert.equal(error.retryable, false)
                return true
            })
            assert.equal(requests.length, 1)
            assert.deepEqual(unsavedLog(logs)?.usage, tokens(9, 1, 10))
        })
    })

    describe('tool call debug logs', () => {
        const REQUESTED = 'Tool call requested'
        const RESULT = 'Tool call result'

        it('logs arguments and results of dependent calls with their round and duration', async () => {
            const { agent, queue, debugLogs } = setup()
            queue.push(toolCalls([calc('c1', 2, 3)]), toolCalls([calc('c2', 5, 10)]), text('15'))

            await agent.run([], user('Add 2 and 3, then add 10'))

            const durations = debugLogs
                .filter(([message]) => message === RESULT)
                .map(([, details]) => details.durationMs)
            assert.equal(durations.length, 2)
            assert.ok(durations.every((ms) => typeof ms === 'number' && ms >= 0))

            const first = { inference: 1, toolRound: 1, toolCallId: 'c1', name: 'calculate' }
            const second = { inference: 2, toolRound: 2, toolCallId: 'c2', name: 'calculate' }
            assert.deepEqual(debugLogs, [
                [REQUESTED, { ...first, arguments: calc('c1', 2, 3).arguments }],
                [
                    RESULT,
                    {
                        ...first,
                        status: 'success',
                        result: { operation: 'add', numbers: [2, 3], result: 5 },
                        durationMs: durations[0],
                    },
                ],
                [REQUESTED, { ...second, arguments: calc('c2', 5, 10).arguments }],
                [
                    RESULT,
                    {
                        ...second,
                        status: 'success',
                        result: { operation: 'add', numbers: [5, 10], result: 15 },
                        durationMs: durations[1],
                    },
                ],
            ])
            assert.doesNotMatch(JSON.stringify(debugLogs), /providerState|signature/)
        })

        it('logs a failed call with its error and duration', async () => {
            const { agent, queue, debugLogs } = setup()
            queue.push(
                toolCalls([{ id: 'f', name: 'fail', arguments: { context: 'Try it' } }]),
                text('Unavailable.'),
            )

            await agent.run([], user('Do it'))

            const [message, details] = debugLogs[1]
            assert.equal(message, RESULT)
            assert.equal(details.status, 'failed')
            assert.deepEqual(details.error, {
                code: 'execution_failed',
                message: 'Service unavailable',
            })
            assert.equal(typeof details.durationMs, 'number')
        })

        it('logs every call of an oversized batch as rejected, without a duration', async () => {
            const { agent, queue, debugLogs } = setup({ limits: { maxToolCalls: 1 } })
            queue.push(toolCalls([calc('a', 1, 1), calc('b', 2, 2)]), text('Sorry.'))

            await agent.run([], user('Two sums'))

            assert.deepEqual(
                debugLogs.map(([message, details]) => [
                    message,
                    details.toolCallId,
                    details.status,
                    'durationMs' in details,
                ]),
                [
                    [REQUESTED, 'a', undefined, false],
                    [REQUESTED, 'b', undefined, false],
                    [RESULT, 'a', 'rejected', false],
                    [RESULT, 'b', 'rejected', false],
                ],
            )
        })

        it('logs a call made despite tool choice none as rejected', async () => {
            const { agent, queue, debugLogs } = setup({ limits: { maxInferences: 1 } })
            queue.push(toolCalls([calc('a', 1, 1)]))

            await assert.rejects(agent.run([], user('Sum')), isLlmError('incomplete'))

            assert.equal(debugLogs.length, 2)
            assert.equal(debugLogs[1][1].status, 'rejected')
            assert.deepEqual(debugLogs[1][1].error, { code: 'unexpected_tool_call' })
        })

        it('does not let a logging failure change the run', async () => {
            const { agent, queue, debugLogs } = setup({ debugFails: true })
            queue.push(toolCalls([calc('a', 1, 1)]), text('2'))

            const result = await agent.run([], user('1 + 1'))

            assert.equal(result.final.text, '2')
            assert.equal(result.metrics.failedToolCalls, 0)
            assert.equal(debugLogs.length, 2)
        })
    })

    describe('token usage', () => {
        it('adds up the usage of every inference', async () => {
            const { agent, queue } = setup()
            queue.push(
                toolCalls([calc('a', 1, 1)], tokens(10, 1, 11)),
                toolCalls([calc('b', 2, 2)], tokens(20, 2, 22)),
                text('4', tokens(30, 3, 33)),
            )

            const result = await agent.run([], user('Sums'))

            assert.deepEqual(result.usage, tokens(60, 6, 66))
            assert.deepEqual(
                result.metrics.perInference.map((metrics) => metrics.usage),
                [tokens(10, 1, 11), tokens(20, 2, 22), tokens(30, 3, 33)],
            )
        })

        it('reports the run as unreported when one inference did not report usage', async () => {
            const { agent, queue } = setup()
            queue.push(toolCalls([calc('a', 1, 1)]), text('2', tokens(30, 3, 33)))

            const result = await agent.run([], user('1 + 1'))

            assert.equal(result.usage, undefined)
            assert.equal(result.metrics.perInference[0].usage, 'unreported')
        })

        it('logs the usage of a failed run once, including a rejected final inference', async () => {
            const { agent, queue, logs } = setup()
            const maxTokens = new LlmError({
                kind: 'incomplete',
                retryable: false,
                reason: 'MAX_TOKENS',
                inference: { model: 'fake-model', usage: tokens(40, 100, 140) },
            })
            queue.push(toolCalls([calc('a', 1, 1)], tokens(10, 1, 11)), maxTokens)

            // The original error, not a wrapper from the graph runtime.
            await assert.rejects(agent.run([], user('Long')), (error) => error === maxTokens)
            assert.equal(unsavedLogs(logs).length, 1)
            const log = unsavedLog(logs)
            assert.deepEqual(log?.usage, tokens(50, 101, 151))
            assert.deepEqual(
                log?.perInference.map((metrics) => metrics.outcome),
                ['tool_calls', 'error'],
            )
        })

        it('logs earlier usage when a later inference fails without reporting any', async () => {
            const { agent, queue, logs } = setup()
            queue.push(
                toolCalls([calc('a', 1, 1)], tokens(10, 1, 11)),
                new LlmError({ kind: 'network', retryable: true }),
            )

            await assert.rejects(agent.run([], user('Hi')), isLlmError('network'))
            assert.deepEqual(unsavedLog(logs)?.usage, tokens(10, 1, 11))
            assert.equal(unsavedLog(logs)?.perInference.length, 1)
        })

        it('logs nothing when the first inference fails before any usage', async () => {
            const { agent, queue, logs } = setup()
            queue.push(new LlmError({ kind: 'network', retryable: true }))

            await assert.rejects(agent.run([], user('Hi')), isLlmError('network'))
            assert.deepEqual(logs, [])
        })

        it('does not log usage for a successful run: the caller saves and logs it once', async () => {
            const { agent, queue, logs } = setup()
            queue.push(toolCalls([calc('a', 1, 1)], tokens(10, 1, 11)), text('2'))

            await agent.run([], user('1 + 1'))

            assert.deepEqual(logs, [])
        })
    })

    describe('graph execution', () => {
        it('completes the longest permitted run within the recursion limit', async () => {
            const { agent, queue } = setup()
            queue.push(
                toolCalls([calc('c1', 1, 1)]),
                toolCalls([calc('c2', 2, 2)]),
                toolCalls([calc('c3', 3, 3)]),
                toolCalls([calc('c4', 4, 4)]),
                text('Done'),
            )

            const result = await agent.run([], user('Keep going'))

            assert.equal(result.metrics.inferences, DEFAULT_AGENT_LIMITS.maxInferences)
            assert.equal(result.metrics.toolRounds, 4)
            assert.equal(result.metrics.stopReason, 'inference_limit')
        })

        it('runs a single permitted inference with tool choice none', async () => {
            const { agent, requests, queue } = setup({ limits: { maxInferences: 1 } })
            queue.push(text('Hello'))

            const result = await agent.run([], user('Hi'))

            assert.equal(result.final.text, 'Hello')
            assert.equal(requests[0].toolChoice, 'none')
            assert.equal(result.metrics.stopReason, 'inference_limit')
        })

        it('keeps concurrent runs of one executor isolated', async () => {
            const { agent, queue, executed } = setup()
            // Answers by what each request contains, whatever order the runs interleave in.
            const respond = (request: LlmRequest): Promise<LlmResponse> => {
                const last = request.messages.at(-1)
                if (last?.role === 'user') {
                    const n = Number(last.content)
                    return Promise.resolve(toolCalls([calc(`call-${n}`, n, n)]))
                }
                assert.ok(last?.role === 'tool')
                return Promise.resolve(text(`answered ${last.results[0].toolCallId}`))
            }
            queue.push(respond, respond, respond, respond)

            const [first, second] = await Promise.all([
                agent.run([], user('1')),
                agent.run([user('earlier'), { role: 'assistant', content: 'ok' }], user('2')),
            ])

            assert.equal(first.final.text, 'answered call-1')
            assert.equal(second.final.text, 'answered call-2')
            assert.deepEqual(executed.sort(), ['1+1', '2+2'])
            assert.equal(first.metrics.executedToolCalls, 1)
            assert.equal(second.metrics.executedToolCalls, 1)
            assert.equal(first.selected.includedTurns, 0)
            assert.equal(second.selected.includedTurns, 1)
        })
    })
})
