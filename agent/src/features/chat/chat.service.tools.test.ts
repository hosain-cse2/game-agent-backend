import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { HttpError } from '../../core/errors/http-error'
import { LlmError } from '../../integrations/llm/llm.errors'
import type {
    LlmProvider,
    LlmRequest,
    LlmResponse,
    LlmToolCall,
    TokenUsage,
} from '../../integrations/llm/llm.types'
import { getToolCalls } from '../../integrations/llm/llm.types'
import type { AgentLimits } from '../agent/agent.executor'
import { DEFAULT_AGENT_LIMITS } from '../agent/agent.executor'
import { calculatorTool } from '../tools/calculator.tool'
import { createToolRegistry } from '../tools/tool.registry'
import { createChatService, MESSAGE_TOO_LONG, SYSTEM_PROMPT } from './chat.service'
import type { ContextConfig } from './context.config'
import { createConversationStore } from './conversation.store'
import { estimateToolDefinitionsTokens } from './token.estimator'

// 1 character = 1 estimated token, no overhead, no margin.
const exact = (inputTokenBudget: number): ContextConfig => ({
    inputTokenBudget,
    charactersPerToken: 1,
    messageOverheadTokens: 0,
    safetyMargin: 0,
})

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
const calc = (id: string, a: number, b: number): LlmToolCall => ({
    id,
    name: 'calculate',
    arguments: { context: `Add ${a} and ${b}`, operation: 'add', numbers: [a, b] },
})
const toolCalls = (calls: LlmToolCall[], usage?: TokenUsage): LlmResponse => ({
    text: '',
    model: 'fake-model',
    usage,
    toolCallMessage: {
        role: 'assistant',
        parts: calls.map((toolCall) => ({ type: 'tool_call', toolCall })),
        providerState: { opaque: true },
    },
})

const createTools = () => {
    const tools = createToolRegistry()
    tools.register(calculatorTool)
    tools.register(
        tool(({ size }) => 'x'.repeat(size), {
            name: 'big',
            description: 'Returns a long text.',
            schema: z.object({ size: z.int() }),
        }),
    )
    return tools
}
const TOOL_TOKENS = estimateToolDefinitionsTokens(createTools().definitions(), exact(1))

// A fake LLM answering from a queue; each entry is a response, an error or a
// promise the test settles later.
const setup = (budget = 100_000, agentLimits?: Partial<AgentLimits>) => {
    const requests: LlmRequest[] = []
    const queue: (LlmResponse | Error | Promise<LlmResponse>)[] = []
    const llm: LlmProvider = {
        generate: (request) => {
            requests.push(request)
            const next = queue.shift()
            if (next === undefined) return Promise.reject(new Error('Unexpected LLM call'))
            return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
        },
    }
    const logs: unknown[][] = []
    const conversations = createConversationStore()
    const chat = createChatService({
        llm,
        conversations,
        logger: { info: (...args: unknown[]) => void logs.push(args) },
        contextConfig: exact(budget),
        tools: createTools(),
        agentLimits: { ...DEFAULT_AGENT_LIMITS, ...agentLimits },
    })
    return { chat, conversations, requests, queue, logs }
}

const isHttpError = (status: number) => (error: unknown) =>
    error instanceof HttpError && error.status === status
const usageLog = (logs: unknown[][]) =>
    logs.find((log) => log[0] === 'LLM usage')?.[1] as Record<string, unknown> | undefined

describe('createChatService with tools', () => {
    it('answers text-only replies with one inference that offers the tools', async () => {
        const service = setup()
        service.queue.push(text('Hello!', tokens(10, 2, 12)))

        const response = await service.chat.sendMessage({ message: 'Hi' })

        assert.equal(response.message.content, 'Hello!')
        assert.equal(service.requests.length, 1)
        assert.equal(service.requests[0].toolChoice, 'auto')
        assert.deepEqual(
            service.requests[0].tools?.map((tool) => tool.name),
            ['calculate', 'big'],
        )
        assert.equal(usageLog(service.logs)?.agent, undefined)
    })

    it('runs one tool round: executes the call, then lets the model answer or call more tools', async () => {
        const service = setup()
        const first = toolCalls([calc('c1', 2, 3)], tokens(30, 5, 40))
        service.queue.push(first, text('2 + 3 = 5\n', tokens(50, 8, 60)))

        const response = await service.chat.sendMessage({ message: 'What is 2 + 3?' })

        assert.equal(response.message.content, '2 + 3 = 5')
        assert.equal(service.requests.length, 2)
        const final = service.requests[1]
        // Inferences are left, so the model may still call tools; it answered instead.
        assert.equal(final.toolChoice, 'auto')
        assert.deepEqual(final.messages, [
            { role: 'user', content: 'What is 2 + 3?' },
            first.toolCallMessage,
            {
                role: 'tool',
                results: [
                    {
                        toolCallId: 'c1',
                        name: 'calculate',
                        output: { result: { operation: 'add', numbers: [2, 3], result: 5 } },
                    },
                ],
            },
        ])

        // The call goes back with its context, which is not repeated in the result.
        const [sentCall] = getToolCalls(first.toolCallMessage!)
        assert.deepEqual(sentCall.arguments, {
            context: 'Add 2 and 3',
            operation: 'add',
            numbers: [2, 3],
        })
        assert.equal(JSON.stringify(final.messages.at(-1)).includes('Add 2 and 3'), false)

        // Only the user message and the final answer are stored, with both usages.
        const conversation = service.conversations.get(response.conversationId)
        assert.deepEqual(conversation?.messages, [
            { role: 'user', content: 'What is 2 + 3?' },
            { role: 'assistant', content: '2 + 3 = 5' },
        ])
        assert.deepEqual(conversation?.usage, {
            ...tokens(80, 13, 100),
            reportedTurns: 1,
            unreportedTurns: 0,
        })
        const firstEstimate = SYSTEM_PROMPT.length + 'What is 2 + 3?'.length + TOOL_TOKENS
        const agent = usageLog(service.logs)?.agent as Record<string, unknown>
        assert.deepEqual(
            { ...agent, perInference: undefined },
            {
                inferences: 2,
                toolRounds: 1,
                requestedToolCalls: 1,
                executedToolCalls: 1,
                failedToolCalls: 0,
                stopReason: 'final_answer',
                perInference: undefined,
            },
        )
        const [firstMetrics, finalMetrics] = agent.perInference as Record<string, unknown>[]
        assert.deepEqual(firstMetrics, {
            toolChoice: 'auto',
            estimatedInputTokens: firstEstimate,
            usage: tokens(30, 5, 40),
            outcome: 'tool_calls',
            requestedToolCalls: 1,
            executedToolCalls: 1,
            failedToolCalls: 0,
        })
        const { estimatedInputTokens: finalEstimate, ...finalRest } = finalMetrics
        assert.deepEqual(finalRest, {
            toolChoice: 'auto',
            usage: tokens(50, 8, 60),
            outcome: 'final_answer',
            requestedToolCalls: 0,
            executedToolCalls: 0,
            failedToolCalls: 0,
        })
        // The final inference's estimate also counts the tool call and result.
        assert.ok((finalEstimate as number) > firstEstimate)
    })

    it('executes several calls from one response, in order, in a single round', async () => {
        const service = setup()
        service.queue.push(
            toolCalls([
                calc('c1', 1, 1),
                { id: 'c2', name: 'unknown', arguments: {} },
                calc('c3', 2, 2),
            ]),
            text('Done'),
        )

        await service.chat.sendMessage({ message: 'Add things' })

        const toolMessage = service.requests[1].messages.at(-1)
        assert.ok(toolMessage && 'results' in toolMessage)
        assert.deepEqual(
            toolMessage.results.map((result) => [result.toolCallId, 'error' in result.output]),
            [
                ['c1', false],
                ['c2', true],
                ['c3', false],
            ],
        )
        assert.equal(service.requests.length, 2)
        assert.equal(
            (usageLog(service.logs)?.agent as { failedToolCalls: number }).failedToolCalls,
            1,
        )
    })

    it('sends invalid arguments back to the model as an error result', async () => {
        const service = setup()
        service.queue.push(
            toolCalls([
                {
                    id: 'c1',
                    name: 'calculate',
                    arguments: { context: 'Add two', operation: 'add', numbers: ['two'] },
                },
            ]),
            text('Sorry, I could not calculate that.'),
        )

        await service.chat.sendMessage({ message: 'Add two' })

        const toolMessage = service.requests[1].messages.at(-1)
        assert.ok(toolMessage && 'results' in toolMessage)
        const output = toolMessage.results[0].output
        assert.ok('error' in output && output.error.code === 'invalid_arguments')
    })

    it('rejects a tool call in the last permitted inference, saving nothing', async () => {
        const service = setup(100_000, { maxInferences: 2 })
        service.queue.push(
            toolCalls([calc('c1', 1, 1)], tokens(10, 1, 11)),
            toolCalls([calc('c2', 2, 2)], tokens(20, 2, 22)),
        )

        await assert.rejects(service.chat.sendMessage({ message: 'Loop?' }), (error) => {
            assert.ok(error instanceof LlmError)
            assert.equal(error.reason, 'UNEXPECTED_TOOL_CALL')
            return true
        })
        assert.deepEqual(
            service.requests.map((request) => request.toolChoice),
            ['auto', 'none'],
        )
        assert.equal(usageLog(service.logs), undefined)
        // Both inferences' usage is logged, because it won't be counted.
        const [message, details] = service.logs[0] as [string, Record<string, unknown>]
        assert.equal(message, 'LLM usage of an unsaved turn')
        assert.deepEqual(details.usage, tokens(30, 3, 33))
    })

    it('checks the budget again before the final inference, dropping older turns first', async () => {
        const message = 'Big please'
        const mandatory = SYSTEM_PROMPT.length + TOOL_TOKENS + message.length
        // Room for the first request with one old turn, but not for the tool result too.
        const service = setup(mandatory + 600)
        const id = service.conversations.create(
            [
                { role: 'user', content: 'u'.repeat(200) },
                { role: 'assistant', content: 'a'.repeat(200) },
            ],
            { ...tokens(0, 0, 0), reportedTurns: 0, unreportedTurns: 0 },
        ).id
        service.queue.push(
            toolCalls([{ id: 'c1', name: 'big', arguments: { context: 'Big text', size: 300 } }]),
            text('Here it is'),
        )

        await service.chat.sendMessage({ conversationId: id, message })

        assert.equal(service.requests[0].messages.length, 3) // old turn + message
        const finalMessages = service.requests[1].messages
        assert.equal(finalMessages.length, 3) // message + calls + results, old turn dropped
        assert.deepEqual(finalMessages[0], { role: 'user', content: message })
        // Stored history is never trimmed.
        assert.equal(service.conversations.get(id)?.messages.length, 4)
    })

    it('fails with a context_limit error (not 400) when the tool results cannot fit', async () => {
        const message = 'Huge please'
        const service = setup(SYSTEM_PROMPT.length + TOOL_TOKENS + message.length + 500)
        service.queue.push(
            toolCalls(
                [{ id: 'c1', name: 'big', arguments: { context: 'Huge text', size: 1000 } }],
                tokens(9, 1, 10),
            ),
        )

        // The user's message was fine: it is this run's tool result that doesn't fit.
        await assert.rejects(service.chat.sendMessage({ message }), (error) => {
            assert.ok(error instanceof LlmError)
            assert.equal(error.kind, 'context_limit')
            return true
        })
        assert.equal(service.requests.length, 1)
        const [logMessage, details] = service.logs[0] as [string, Record<string, unknown>]
        assert.equal(logMessage, 'LLM usage of an unsaved turn')
        assert.deepEqual(details.usage, tokens(9, 1, 10))
    })

    it('rejects a message that cannot fit with the tool definitions, without calling the LLM', async () => {
        const service = setup(SYSTEM_PROMPT.length + TOOL_TOKENS + 5)
        await assert.rejects(service.chat.sendMessage({ message: 'too long' }), {
            name: 'HttpError',
            status: 400,
            message: MESSAGE_TOO_LONG,
        })
        assert.equal(service.requests.length, 0)
    })

    it('refuses to start when the system prompt and tools alone exceed the budget', () => {
        assert.throws(
            () => setup(SYSTEM_PROMPT.length + TOOL_TOKENS - 1),
            /system prompt and tool definitions alone exceed/,
        )
    })

    it('marks the turn unreported when one of its inferences reports no usage', async () => {
        const service = setup()
        service.queue.push(toolCalls([calc('c1', 1, 1)]), text('2', tokens(50, 1, 51)))

        const response = await service.chat.sendMessage({ message: '1 + 1?' })

        assert.deepEqual(service.conversations.get(response.conversationId)?.usage, {
            ...tokens(0, 0, 0),
            reportedTurns: 0,
            unreportedTurns: 1,
        })
        assert.equal(usageLog(service.logs)?.turn, 'unreported')
    })

    it('keeps the conversation busy during the tool round, and releases it afterwards', async () => {
        const service = setup()
        service.queue.push(text('First'))
        const { conversationId } = await service.chat.sendMessage({ message: 'Start' })

        let finish: (response: LlmResponse) => void = () => {}
        service.queue.push(
            toolCalls([calc('c1', 1, 1)]),
            new Promise<LlmResponse>((resolve) => (finish = resolve)),
        )
        const pending = service.chat.sendMessage({ conversationId, message: '1 + 1?' })
        // Let the first inference and the tool run; the final inference is now waiting.
        await new Promise((resolve) => setTimeout(resolve, 5))

        await assert.rejects(
            service.chat.sendMessage({ conversationId, message: 'Again' }),
            isHttpError(409),
        )
        finish(text('2'))
        await pending

        service.queue.push(text('Free again'))
        const next = await service.chat.sendMessage({ conversationId, message: 'Next' })
        assert.equal(next.message.content, 'Free again')
        assert.equal(service.conversations.get(conversationId)?.messages.length, 6)
    })

    it('releases the conversation and saves nothing when the final inference fails', async () => {
        const service = setup()
        service.queue.push(text('First'))
        const { conversationId } = await service.chat.sendMessage({ message: 'Start' })
        service.queue.push(
            toolCalls([calc('c1', 1, 1)]),
            new LlmError({ kind: 'http', retryable: true, status: 503 }),
        )

        await assert.rejects(
            service.chat.sendMessage({ conversationId, message: '1 + 1?' }),
            LlmError,
        )
        assert.equal(service.conversations.get(conversationId)?.messages.length, 2)

        service.queue.push(text('Works'))
        await service.chat.sendMessage({ conversationId, message: 'Retry' })
        assert.equal(service.conversations.get(conversationId)?.messages.length, 4)
    })

    it('sends no tools when none are registered', async () => {
        const requests: LlmRequest[] = []
        const chat = createChatService({
            llm: { generate: (request) => (requests.push(request), Promise.resolve(text('Hi'))) },
            conversations: createConversationStore(),
            logger: { info: () => {} },
        })
        await chat.sendMessage({ message: 'Hello' })
        assert.equal('tools' in requests[0], false)
        assert.equal('toolChoice' in requests[0], false)
    })
})
