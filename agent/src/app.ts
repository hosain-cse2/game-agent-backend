import cors from 'cors'
import type { Express } from 'express'
import express from 'express'
import { errorHandler, notFoundHandler } from './core/errors/error-handler'
import type { Logger } from './core/logging/logger'
import { createChatRouter } from './features/chat/chat.routes'
import { createChatService } from './features/chat/chat.service'
import type { ContextConfig } from './features/chat/context.config'
import type { ConversationStore } from './features/chat/conversation.store'
import type { ToolRegistry } from './features/tools/tool.registry'
import type { LlmProvider } from './integrations/llm/llm.types'

type AppConfig = {
    corsOrigin: string
    llmProvider: LlmProvider
    conversationStore: ConversationStore
    // Defaults to console at info level; tests pass a silent one.
    logger?: Logger
    // Defaults to DEFAULT_CONTEXT_CONFIG; invalid settings stop the app from being built.
    contextConfig?: ContextConfig
    // Tools the model may call; defaults to none.
    toolRegistry?: ToolRegistry
}

// Builds the app from explicit config and dependencies instead of reading
// process.env or creating them itself, so tests can pass fakes.
export const createApp = ({
    corsOrigin,
    llmProvider,
    conversationStore,
    logger,
    contextConfig,
    toolRegistry,
}: AppConfig): Express => {
    const app = express()

    // A list (not a bare string) makes cors send Access-Control-Allow-Origin
    // only when the request's Origin matches, and omit it otherwise.
    app.use(cors({ origin: [corsOrigin], methods: ['GET', 'POST'] }))
    app.use(express.json({ limit: '32kb' }))

    app.get('/health', (_req, res) => {
        res.json({ status: 'ok' })
    })

    // Created once per app, so its in-flight guard is shared by all requests.
    const chatService = createChatService({
        llm: llmProvider,
        conversations: conversationStore,
        logger,
        contextConfig,
        tools: toolRegistry,
    })
    app.use('/api/chat', createChatRouter(chatService))

    // Order matters: these run only if no route above handled the request.
    app.use(notFoundHandler)
    app.use(errorHandler)

    return app
}
