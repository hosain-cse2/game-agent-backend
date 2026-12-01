import cors from 'cors'
import express from 'express'
import type { Express } from 'express'
import { errorHandler, notFoundHandler } from './core/errors/error-handler'
import { chatRouter } from './features/chat/chat.routes'

type AppConfig = {
    corsOrigin: string
}

// Builds the app from explicit config instead of reading process.env,
// so tests can create an app with any settings.
export const createApp = ({ corsOrigin }: AppConfig): Express => {
    const app = express()

    // A list (not a bare string) makes cors send Access-Control-Allow-Origin
    // only when the request's Origin matches, and omit it otherwise.
    app.use(cors({ origin: [corsOrigin], methods: ['GET', 'POST'] }))
    app.use(express.json({ limit: '32kb' }))

    app.get('/health', (_req, res) => {
        res.json({ status: 'ok' })
    })

    app.use('/api/chat', chatRouter)

    // Order matters: these run only if no route above handled the request.
    app.use(notFoundHandler)
    app.use(errorHandler)

    return app
}
