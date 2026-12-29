import { createApp } from './app'
import { parseEnv } from './config/env'
import { createShutdown } from './core/lifecycle/graceful-shutdown'
import { createLogger } from './core/logging/logger'
import { createConversationStore } from './features/chat/conversation.store'
import { calculatorTool } from './features/tools/calculator.tool'
import { createToolRegistry } from './features/tools/tool.registry'
import { createGeminiProvider } from './integrations/llm/gemini/gemini.provider'
import { connectMcpServers, createStdioTransport } from './integrations/mcp/mcp.connection'

// Composition root: the only place that creates real dependencies, and the only
// file that knows Gemini and the MCP servers are in use.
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

    // One connection per configured MCP server for the app's lifetime. A
    // configured server that fails to start stops the app: running without its
    // tools would be confusing. A new server is one more entry here.
    const configuredMcpServers = [
        {
            name: 'game-mcp-server',
            setting: 'GAME_MCP_SERVER_PATH',
            entryPath: env.GAME_MCP_SERVER_PATH,
        },
        {
            name: 'game-reviews-mcp-server',
            setting: 'GAME_REVIEWS_MCP_SERVER_PATH',
            entryPath: env.GAME_REVIEWS_MCP_SERVER_PATH,
        },
    ]
    const mcpServers = configuredMcpServers.flatMap(({ name, setting, entryPath }) => {
        if (entryPath === undefined) {
            logger.info(`MCP server ${name} disabled: ${setting} is not set`)
            return []
        }
        return [{ name, transport: createStdioTransport(entryPath, setting) }]
    })
    const mcpConnection = await connectMcpServers({
        servers: mcpServers,
        registry: toolRegistry,
        logger,
    })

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
            await mcpConnection.close()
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
