import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { createAgentExecutor, DEFAULT_AGENT_LIMITS } from '../../features/agent/agent.executor'
import type { AgentLimits } from '../../features/agent/agent.executor'
import { DEFAULT_CONTEXT_CONFIG } from '../../features/chat/context.config'
import { calculatorTool } from '../../features/tools/calculator.tool'
import { executeToolCall } from '../../features/tools/tool.executor'
import { createToolRegistry } from '../../features/tools/tool.registry'
import { LlmError } from '../llm/llm.errors'
import type { LlmProvider, LlmRequest, LlmResponse, LlmToolCall } from '../llm/llm.types'
import { connectMcpTools, createStdioTransport } from './mcp.connection'

const toolCalls = (...calls: LlmToolCall[]): LlmResponse => ({
    text: '',
    model: 'fake-model',
    toolCallMessage: {
        role: 'assistant',
        parts: calls.map((toolCall) => ({ type: 'tool_call', toolCall })),
        providerState: { opaque: true },
    },
})
const search = (id: string): LlmToolCall => ({
    id,
    name: 'searchGames',
    arguments: { context: 'Find RPG games', genre: 'RPG', limit: 2 },
})

// The agent loop with calculate and the tools of an in-memory MCP server.
const setup = async (limits: Partial<AgentLimits> = {}) => {
    const server = new McpServer({ name: 'games', version: '1.0.0' })
    let searches = 0
    server.registerTool(
        'searchGames',
        {
            description: 'Search games by genre.',
            inputSchema: z.object({ genre: z.string(), limit: z.int() }),
            outputSchema: z.object({
                games: z.array(z.object({ name: z.string(), price: z.number() })),
            }),
        },
        () => {
            searches += 1
            const output = {
                games: [
                    { name: "Baldur's Gate 3", price: 59.99 },
                    { name: 'The Witcher 3', price: 29.99 },
                ],
            }
            return {
                content: [{ type: 'text', text: JSON.stringify(output) }],
                structuredContent: output,
            }
        },
    )
    // Answers only when its call is cancelled; the promise lets a test wait for that.
    let reportCancellationReceived = () => {}
    const cancellationReceived = new Promise<void>(
        (resolve) => (reportCancellationReceived = resolve),
    )
    server.registerTool(
        'waitsForCancel',
        { description: 'Answers only when cancelled.', inputSchema: z.object({}) },
        (_args, ctx) =>
            new Promise<CallToolResult>((resolve) => {
                ctx.mcpReq.signal.addEventListener(
                    'abort',
                    () => {
                        reportCancellationReceived()
                        resolve({ content: [{ type: 'text', text: 'cancelled' }] })
                    },
                    { once: true },
                )
            }),
    )
    const tools = createToolRegistry()
    tools.register(calculatorTool)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    const connection = await connectMcpTools({
        transport: clientTransport,
        registry: tools,
        logger: { info: () => {} },
    })

    const requests: LlmRequest[] = []
    const queue: LlmResponse[] = []
    const llm: LlmProvider = {
        generate: (request) => {
            requests.push(request)
            const next = queue.shift()
            return next ? Promise.resolve(next) : Promise.reject(new Error('Unexpected LLM call'))
        },
    }
    const agent = createAgentExecutor({
        llm,
        tools,
        systemPrompt: 'System.',
        temperature: 1,
        maxOutputTokens: 100,
        contextConfig: DEFAULT_CONTEXT_CONFIG,
        limits: { ...DEFAULT_AGENT_LIMITS, ...limits },
        logger: { info: () => {} },
    })
    return { agent, queue, requests, connection, cancellationReceived, searches: () => searches }
}

describe('MCP tools in the agent loop', () => {
    it('runs an MCP tool and then the local calculator in one run', async () => {
        const { agent, queue, requests, connection } = await setup()
        queue.push(
            toolCalls(search('s1')),
            toolCalls({
                id: 'c1',
                name: 'calculate',
                arguments: {
                    context: "Total of Baldur's Gate 3 (59.99) and The Witcher 3 (29.99)",
                    operation: 'add',
                    numbers: [59.99, 29.99],
                },
            }),
            { text: 'The total is €89.98.', model: 'fake-model' },
        )

        const result = await agent.run([], { role: 'user', content: 'Two RPGs and their total' })

        // Both kinds of tool are offered in the same request.
        assert.deepEqual(
            requests[0].tools?.map((tool) => tool.name),
            ['calculate', 'searchGames', 'waitsForCancel'],
        )
        const searchResult = requests[1].messages.at(-1)
        assert.deepEqual(searchResult, {
            role: 'tool',
            results: [
                {
                    toolCallId: 's1',
                    name: 'searchGames',
                    output: {
                        result: {
                            games: [
                                { name: "Baldur's Gate 3", price: 59.99 },
                                { name: 'The Witcher 3', price: 29.99 },
                            ],
                        },
                    },
                },
            ],
        })
        const calculation = requests[2].messages.at(-1)
        assert.ok(calculation?.role === 'tool')
        assert.deepEqual(calculation.results[0].output, {
            result: { operation: 'add', numbers: [59.99, 29.99], result: 89.98 },
        })
        assert.equal(result.final.text, 'The total is €89.98.')
        assert.equal(result.metrics.executedToolCalls, 2)
        assert.equal(result.metrics.toolRounds, 2)
        await connection.close()
    })

    it('counts MCP calls against the tool-call limit, without calling the server', async () => {
        const { agent, queue, connection, searches } = await setup({ maxToolCalls: 1 })
        queue.push(toolCalls(search('s1'), search('s2')), { text: 'Sorry.', model: 'fake-model' })

        const result = await agent.run([], { role: 'user', content: 'Search twice' })

        assert.equal(searches(), 0)
        assert.equal(result.metrics.requestedToolCalls, 2)
        assert.equal(result.metrics.executedToolCalls, 0)
        assert.equal(result.metrics.stopReason, 'tool_call_limit')
        await connection.close()
    })

    it(
        'stops an unanswered MCP call at the run deadline and cancels it',
        { timeout: 5_000 },
        async () => {
            // The tool never answers by itself and its own timeout (10 s) is far away,
            // so only the run deadline can end the run. The deadline leaves time for
            // the call to reach the server first.
            const { agent, queue, connection, cancellationReceived } = await setup({
                maxDurationMs: 500,
            })
            queue.push(
                toolCalls({ id: 'w', name: 'waitsForCancel', arguments: { context: 'Wait' } }),
            )

            await assert.rejects(
                agent.run([], { role: 'user', content: 'Wait' }),
                (error) => error instanceof LlmError && error.kind === 'timeout',
            )
            await cancellationReceived
            await connection.close()
        },
    )
})

// The real standalone server over stdio. It must be built first
// (cd ../mcp-server/game-mcp-server && npm run build); otherwise this is skipped.
const SERVER_ENTRY = path.resolve(__dirname, '../../../../mcp-server/game-mcp-server/dist/index.js')

describe(
    'the real game MCP server over stdio',
    { skip: !existsSync(SERVER_ENTRY) && 'not built' },
    () => {
        it('starts the process, discovers searchGames, runs it and ends the process on close', async () => {
            const transport = createStdioTransport(SERVER_ENTRY)
            assert.ok(transport instanceof StdioClientTransport)
            const registry = createToolRegistry()
            registry.register(calculatorTool)

            const connection = await connectMcpTools({
                transport,
                registry,
                logger: { info: () => {} },
            })
            const pid = transport.pid
            assert.ok(pid !== null)
            assert.deepEqual(connection.toolNames, ['searchGames'])

            const result = await executeToolCall(registry, {
                id: 'c1',
                name: 'searchGames',
                arguments: { context: 'Three RPGs', genre: 'rpg', limit: 3 },
            })
            assert.deepEqual(result.output, {
                result: {
                    games: [
                        {
                            id: 'baldurs-gate-3',
                            name: "Baldur's Gate 3",
                            genre: 'RPG',
                            price: 59.99,
                            currency: 'EUR',
                        },
                        {
                            id: 'the-witcher-3',
                            name: 'The Witcher 3',
                            genre: 'RPG',
                            price: 29.99,
                            currency: 'EUR',
                        },
                        {
                            id: 'skyrim',
                            name: 'Skyrim',
                            genre: 'RPG',
                            price: 39.99,
                            currency: 'EUR',
                        },
                    ],
                },
            })

            // close() resolves after the process has exited (the SDK waits for its 'close' event).
            await connection.close()
            assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
        })
    },
)
