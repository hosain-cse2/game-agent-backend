import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { tool } from '@langchain/core/tools'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { calculatorTool } from '../../features/tools/calculator.tool'
import { executeToolCall } from '../../features/tools/tool.executor'
import { createToolRegistry } from '../../features/tools/tool.registry'
import type { LlmToolCall } from '../llm/llm.types'
import { connectMcpTools, createStdioTransport } from './mcp.connection'

const GAMES = [
    { name: "Baldur's Gate 3", genre: 'RPG', price: 59.99 },
    { name: 'The Witcher 3', genre: 'RPG', price: 29.99 },
    { name: 'Portal 2', genre: 'Puzzle', price: 9.99 },
]

// A small MCP server from the official SDK, with one tool per kind of result.
const createTestServer = () => {
    const server = new McpServer({ name: 'test-server', version: '9.9.9' })
    const calls: string[] = []
    server.registerTool(
        'searchGames',
        {
            description: 'Search games by genre.',
            inputSchema: z.object({ genre: z.string().min(1), limit: z.int().min(1).max(10) }),
            outputSchema: z.object({
                games: z.array(
                    z.object({ name: z.string(), genre: z.string(), price: z.number() }),
                ),
            }),
        },
        ({ genre, limit }) => {
            calls.push('searchGames')
            const output = {
                games: GAMES.filter(
                    (game) => game.genre.toLowerCase() === genre.toLowerCase(),
                ).slice(0, limit),
            }
            return {
                content: [{ type: 'text', text: JSON.stringify(output) }],
                structuredContent: output,
            }
        },
    )
    const greet = server.registerTool(
        'greet',
        { description: 'Greets someone.', inputSchema: z.object({ name: z.string() }) },
        ({ name }) => ({ content: [{ type: 'text', text: `Hello ${name}` }] }),
    )
    // Answers only when its call is cancelled, so a test decides exactly when it
    // ends, without timers. The two promises let the test wait for each step.
    let reportCallStarted = () => {}
    let reportCancellationReceived = () => {}
    const callStarted = new Promise<void>((resolve) => (reportCallStarted = resolve))
    const cancellationReceived = new Promise<void>(
        (resolve) => (reportCancellationReceived = resolve),
    )
    server.registerTool(
        'waitsForCancel',
        { description: 'Answers only when cancelled.', inputSchema: z.object({}) },
        (_args, ctx) =>
            new Promise<CallToolResult>((resolve) => {
                reportCallStarted()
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
    server.registerTool(
        'refuses',
        { description: 'Always reports an error.', inputSchema: z.object({}) },
        () => ({ content: [{ type: 'text', text: 'x'.repeat(2000) }], isError: true }),
    )
    server.registerTool(
        'picture',
        { description: 'Returns an image.', inputSchema: z.object({}) },
        () => ({ content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }] }),
    )
    server.registerTool(
        'brokenOutput',
        {
            description: 'Breaks its own output schema.',
            inputSchema: z.object({}),
            outputSchema: z.object({ total: z.number() }),
        },
        () => ({ content: [{ type: 'text', text: '{}' }], structuredContent: { total: 'many' } }),
    )
    return { server, calls, greet, callStarted, cancellationReceived }
}

const setup = async ({ toolTimeoutMs = 5_000, server = createTestServer().server } = {}) => {
    const registry = createToolRegistry()
    registry.register(calculatorTool)
    const logs: unknown[][] = []
    const logger = { info: (...args: unknown[]) => void logs.push(args) }
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    const connection = await connectMcpTools({
        transport: clientTransport,
        registry,
        logger,
        toolTimeoutMs,
    })
    return { registry, connection, logs, server }
}

const call = (name: string, args: Record<string, unknown>): LlmToolCall => ({
    id: `call-${name}`,
    name,
    arguments: { context: `Testing ${name}`, ...args },
})

describe('connectMcpTools', () => {
    it('discovers the tools and registers them next to local tools', async () => {
        const { registry, connection, logs } = await setup()

        assert.deepEqual(connection.toolNames, [
            'searchGames',
            'greet',
            'waitsForCancel',
            'refuses',
            'picture',
            'brokenOutput',
        ])
        assert.deepEqual(
            registry.definitions().map((definition) => definition.name),
            ['calculate', ...connection.toolNames],
        )
        assert.deepEqual(logs[0], [
            'MCP server connected',
            { server: 'test-server', version: '9.9.9', tools: connection.toolNames },
        ])
        await connection.close()
    })

    it('maps the discovered schema, adding the context', async () => {
        const { registry, connection } = await setup()

        const search = registry
            .definitions()
            .find((definition) => definition.name === 'searchGames')
        assert.ok(search)
        assert.equal(search.description, 'Search games by genre.')
        assert.equal('$schema' in search.parameters, false)
        assert.deepEqual(search.parameters.required, ['context', 'genre', 'limit'])
        assert.deepEqual(Object.keys(search.parameters.properties as object), [
            'context',
            'genre',
            'limit',
        ])
        assert.deepEqual((search.parameters.properties as Record<string, unknown>).limit, {
            type: 'integer',
            minimum: 1,
            maximum: 10,
        })
        await connection.close()
    })

    describe('tool calls', () => {
        it('returns structuredContent only, and removes the context before the call', async () => {
            const { registry, connection } = await setup()

            const result = await executeToolCall(
                registry,
                call('searchGames', { genre: 'rpg', limit: 2 }),
            )

            assert.deepEqual(result.output, {
                result: {
                    games: [
                        { name: "Baldur's Gate 3", genre: 'RPG', price: 59.99 },
                        { name: 'The Witcher 3', genre: 'RPG', price: 29.99 },
                    ],
                },
            })
            await connection.close()
        })

        it('falls back to the text when there is no structuredContent', async () => {
            const { registry, connection } = await setup()
            const result = await executeToolCall(registry, call('greet', { name: 'Ada' }))
            assert.deepEqual(result.output, { result: 'Hello Ada' })
            await connection.close()
        })

        it('returns the server validation message for invalid arguments, as a recoverable error', async () => {
            const { registry, connection } = await setup()

            const result = await executeToolCall(
                registry,
                call('searchGames', { genre: 'rpg', limit: 20 }),
            )

            assert.ok('error' in result.output)
            assert.equal(result.output.error.code, 'execution_failed')
            assert.match(result.output.error.message, /Input validation error.*limit/)
            await connection.close()
        })

        it('rejects a missing context before contacting the server', async () => {
            const { registry, connection } = await setup()
            const result = await executeToolCall(registry, {
                id: 'c1',
                name: 'searchGames',
                arguments: { genre: 'rpg', limit: 2 },
            })
            assert.ok('error' in result.output)
            assert.equal(result.output.error.code, 'invalid_arguments')
            await connection.close()
        })

        it('reports isError results as errors, with long text shortened', async () => {
            const { registry, connection } = await setup()
            const result = await executeToolCall(registry, call('refuses', {}))
            assert.ok('error' in result.output)
            assert.equal(result.output.error.message, 'x'.repeat(500))
            await connection.close()
        })

        it('reports a result that breaks its output schema as an error', async () => {
            // The SDK server checks its own output and sends isError, before the client's check.
            const { registry, connection } = await setup()
            const result = await executeToolCall(registry, call('brokenOutput', {}))
            assert.ok('error' in result.output)
            assert.match(result.output.error.message, /^Output validation error/)
            await connection.close()
        })

        it('rejects content types it cannot use', async () => {
            const { registry, connection } = await setup()
            const result = await executeToolCall(registry, call('picture', {}))
            assert.deepEqual(result.output, {
                error: {
                    code: 'execution_failed',
                    message: 'The tool returned a result GameAgent cannot use.',
                },
            })
            await connection.close()
        })

        it('turns a protocol error into a generic message', async () => {
            const { server, greet } = createTestServer()
            const { registry, connection, logs } = await setup({ server })
            // The server switched the tool off after discovery, so it rejects the call.
            greet.disable()

            const result = await executeToolCall(registry, call('greet', { name: 'Ada' }))

            assert.deepEqual(result.output, {
                error: { code: 'execution_failed', message: 'The tool server rejected the call.' },
            })
            assert.deepEqual(logs.at(-1), [
                'MCP tool call failed',
                { tool: 'greet', reason: '-32602' },
            ])
            await connection.close()
        })

        it(
            'times out after the tool timeout and cancels the call',
            { timeout: 5_000 },
            async () => {
                const testServer = createTestServer()
                const { registry, connection, logs } = await setup({
                    server: testServer.server,
                    toolTimeoutMs: 50,
                })

                // The tool never answers by itself, so only the timeout can end the call.
                const result = await executeToolCall(registry, call('waitsForCancel', {}))

                assert.deepEqual(result.output, {
                    error: {
                        code: 'execution_failed',
                        message: 'The tool did not respond within 0.05 seconds.',
                    },
                })
                assert.deepEqual(logs.at(-1), [
                    'MCP tool call failed',
                    { tool: 'waitsForCancel', reason: 'REQUEST_TIMEOUT' },
                ])
                await testServer.cancellationReceived
                await connection.close()
            },
        )

        it(
            'stops at the run deadline, before the tool timeout, and says so',
            { timeout: 5_000 },
            async () => {
                const testServer = createTestServer()
                const { registry, connection } = await setup({
                    server: testServer.server,
                    toolTimeoutMs: 5_000,
                })
                const deadline = new AbortController()

                const pendingResult = executeToolCall(
                    registry,
                    call('waitsForCancel', {}),
                    deadline.signal,
                )
                // The deadline passes while the server is running the tool.
                await testServer.callStarted
                deadline.abort()
                const result = await pendingResult

                assert.deepEqual(result.output, {
                    error: {
                        code: 'execution_failed',
                        message: 'Stopped: the request ran out of time.',
                    },
                })
                // The cancellation reaches the server.
                await testServer.cancellationReceived
                await connection.close()
            },
        )

        it('fails calls after the server disconnects, and logs the disconnect', async () => {
            const { registry, connection, logs, server } = await setup()

            await server.close()
            const result = await executeToolCall(registry, call('greet', { name: 'Ada' }))

            assert.deepEqual(result.output, {
                error: { code: 'execution_failed', message: 'The tool is unavailable.' },
            })
            assert.ok(
                logs.some(([message]) => String(message).startsWith('MCP server disconnected')),
            )
            await connection.close()
        })
    })

    describe('startup failures', () => {
        it('closes the connection when registration fails, e.g. on a name clash', async () => {
            const { server } = createTestServer()
            let serverClosed = false
            server.server.onclose = () => {
                serverClosed = true
            }
            const registry = createToolRegistry()
            registry.register(
                tool(() => 'Hi', { name: 'greet', description: 'Greets.', schema: z.object({}) }),
            )
            const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
            await server.connect(serverTransport)

            await assert.rejects(
                connectMcpTools({
                    transport: clientTransport,
                    registry,
                    logger: { info: () => {} },
                }),
                /MCP startup failed: A tool named "greet" is already registered/,
            )
            assert.equal(serverClosed, true)
        })

        it('rejects a tool with its own context argument', async () => {
            const server = new McpServer({ name: 'conflict', version: '1.0.0' })
            server.registerTool(
                'note',
                { description: 'Notes.', inputSchema: z.object({ context: z.string() }) },
                () => ({ content: [{ type: 'text', text: 'ok' }] }),
            )
            const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
            await server.connect(serverTransport)

            await assert.rejects(
                connectMcpTools({
                    transport: clientTransport,
                    registry: createToolRegistry(),
                    logger: { info: () => {} },
                }),
                /own "context"/,
            )
        })

        it('fails when the connection closes during the handshake', async () => {
            const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
            await serverTransport.close()
            await assert.rejects(
                connectMcpTools({
                    transport: clientTransport,
                    registry: createToolRegistry(),
                    logger: { info: () => {} },
                }),
                /MCP startup failed/,
            )
        })
    })

    it('closes only once, even when called again', async () => {
        const { connection, server } = await setup()
        let closes = 0
        server.server.onclose = () => {
            closes += 1
        }
        await Promise.all([connection.close(), connection.close()])
        await connection.close()
        assert.equal(closes, 1)
    })
})

describe('createStdioTransport', () => {
    it('refuses a path that is not a file', () => {
        assert.throws(
            () => createStdioTransport('./does-not-exist/index.js'),
            /GAME_MCP_SERVER_PATH: no file at .*does-not-exist.*Build the MCP server first/,
        )
    })
})
