import { createApp } from './app'
import { parseEnv } from './config/env'
import { createShutdown } from './core/lifecycle/graceful-shutdown'
import { createLogger } from './core/logging/logger'
import { createConversationStore } from './features/chat/conversation.store'
import { calculatorTool } from './features/tools/calculator.tool'
import { createToolRegistry } from './features/tools/tool.registry'
import { createGeminiProvider } from './integrations/llm/gemini/gemini.provider'
import type { McpConnection } from './integrations/mcp/mcp.connection'
import { connectMcpTools, createStdioTransport } from './integrations/mcp/mcp.connection'

// Composition root: the only place that creates real dependencies, and the only
// file that knows Gemini and the game MCP server are in use.
const main = async (): Promise<void> => {
    // Fail fast: refuse to start with invalid configuration.
    const env = parseEnv(process.env)
    const logger = createLogger(env.LOG_LEVEL)
    const llmProvider = createGeminiProvider({
        apiKey: env.GEMINI_API_KEY,
        model: env.GEMINI_MODEL,
    })
    // One store for the whole process lifetime; lost on restart (in memory only).
    const conversationStore = createConversationStore()

    // Every tool the model may call, registered before the app is built.
    const toolRegistry = createToolRegistry()
    toolRegistry.register(calculatorTool)

    // One MCP connection for the app's lifetime. A configured server that fails
    // to start stops the app: running without its tools would be confusing.
    let mcpConnection: McpConnection | undefined
    if (env.GAME_MCP_SERVER_PATH === undefined) {
        logger.info('MCP disabled: GAME_MCP_SERVER_PATH is not set')
    } else {
        mcpConnection = await connectMcpTools({
            transport: createStdioTransport(env.GAME_MCP_SERVER_PATH),
            registry: toolRegistry,
            logger,
        })
    }

    const app = createApp({
        corsOrigin: env.CORS_ORIGIN,
        llmProvider,
        conversationStore,
        logger,
        toolRegistry,
    })
    const server = app.listen(env.PORT, () => {
        logger.info(`Server listening on port ${env.PORT}`)
    })

    const shutdown = createShutdown({
        server,
        cleanup: async () => {
            await mcpConnection?.close()
        },
        logger,
    })
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.on(signal, () => {
            void shutdown(signal).then(() => process.exit(0))
        })
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
})
