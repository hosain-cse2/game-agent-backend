import { statSync } from 'node:fs'
import path from 'node:path'
import type { Tool as McpTool, Transport } from '@modelcontextprotocol/client'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import type { Logger } from '../../core/logging/logger'
import type { ToolRegistry } from '../../features/tools/tool.registry'
import { MCP_TOOL_TIMEOUT_MS, toExternalTool } from './mcp.tools'

// For each startup step: connecting (handshake) and each discovery page.
export const MCP_STARTUP_TIMEOUT_MS = 10_000

const CLIENT_INFO = { name: 'game-agent', version: '1.0.0' }

export type McpConnection = {
    // Names of the tools added to the registry.
    readonly toolNames: readonly string[]
    // Closes the connection, which also ends a stdio server's process. Safe to call twice.
    readonly close: () => Promise<void>
}

// Starts `node <entryPath>` as a child process speaking MCP over stdio. A
// relative path is resolved against the working directory, like .env is. No
// shell is involved, and the child only inherits the SDK's short list of safe
// environment variables (HOME, PATH, ...), so it never sees GEMINI_API_KEY.
export const createStdioTransport = (entryPath: string): Transport => {
    const absolutePath = path.resolve(entryPath)
    if (!statSync(absolutePath, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(
            `GAME_MCP_SERVER_PATH: no file at ${absolutePath}. Build the MCP server first (npm run build).`,
        )
    }
    // stderr is inherited, so the server's own diagnostics appear in our terminal.
    return new StdioClientTransport({ command: process.execPath, args: [absolutePath] })
}

// Every tool, following pagination cursors.
const discoverTools = async (client: Client): Promise<McpTool[]> => {
    const tools: McpTool[] = []
    let cursor: string | undefined
    do {
        const page = await client.listTools(cursor === undefined ? undefined : { cursor }, {
            timeout: MCP_STARTUP_TIMEOUT_MS,
        })
        tools.push(...page.tools)
        cursor = page.nextCursor
    } while (cursor !== undefined)
    return tools
}

type ConnectOptions = {
    transport: Transport
    registry: ToolRegistry
    logger: Logger
    // Tests pass a shorter one.
    toolTimeoutMs?: number
}

// Connects, discovers the server's tools once and registers them. If any step
// fails, the connection is closed before the error is rethrown, so a failed
// startup leaves no child process behind. Tools are not rediscovered later.
export const connectMcpTools = async ({
    transport,
    registry,
    logger,
    toolTimeoutMs = MCP_TOOL_TIMEOUT_MS,
}: ConnectOptions): Promise<McpConnection> => {
    const client = new Client(CLIENT_INFO)
    let closing: Promise<void> | undefined
    let startupComplete = false
    const close = (): Promise<void> => (closing ??= client.close())

    // A failed startup reports its own error instead.
    client.onclose = () => {
        if (startupComplete && closing === undefined) {
            logger.info('MCP server disconnected; its tools fail until GameAgent restarts')
        }
    }

    try {
        await client.connect(transport, { timeout: MCP_STARTUP_TIMEOUT_MS })
        const serverInfo = client.getServerVersion()
        const tools = await discoverTools(client)
        for (const tool of tools) {
            registry.registerExternal(toExternalTool(client, tool, logger, toolTimeoutMs))
        }
        const toolNames = tools.map((tool) => tool.name)
        logger.info('MCP server connected', {
            server: serverInfo?.name ?? 'unknown',
            version: serverInfo?.version ?? 'unknown',
            tools: toolNames,
        })
        startupComplete = true
        return { toolNames, close }
    } catch (error) {
        await close().catch(() => {
            // Ignored on purpose: the original error is the one to report.
        })
        throw new Error(
            `MCP startup failed: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
        )
    }
}
