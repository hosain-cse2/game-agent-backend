import type { ErrorRequestHandler, RequestHandler } from 'express'
import { ZodError } from 'zod'

// Every error response has this shape, so the frontend handles errors one way.
export type ErrorResponse = {
    error: {
        message: string
        details?: { path: string; message: string }[]
    }
}

// Errors from express.json() (body-parser) carry a `status` and a `type`.
const getStatus = (err: unknown): number | undefined =>
    typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number'
        ? err.status
        : undefined

const getType = (err: unknown): string | undefined =>
    typeof err === 'object' && err !== null && 'type' in err && typeof err.type === 'string'
        ? err.type
        : undefined

const toResponse = (err: unknown): { status: number; body: ErrorResponse } => {
    // Assumes every ZodError comes from request validation. That stops being
    // true once LLM output, tool arguments or external APIs are validated:
    // see README "Future considerations".
    if (err instanceof ZodError) {
        const details = err.issues.map((issue) => ({
            path: issue.path.map(String).join('.'),
            message: issue.message,
        }))
        return { status: 400, body: { error: { message: 'Invalid request body', details } } }
    }

    const type = getType(err)
    if (type === 'entity.parse.failed') {
        return { status: 400, body: { error: { message: 'Malformed JSON in request body' } } }
    }
    if (type === 'entity.too.large') {
        return { status: 413, body: { error: { message: 'Request body is too large' } } }
    }

    // Other client errors from Express: keep the status, but not the raw message.
    const status = getStatus(err)
    if (status !== undefined && status >= 400 && status < 500) {
        return { status, body: { error: { message: 'Invalid request' } } }
    }

    return { status: 500, body: { error: { message: 'Internal server error' } } }
}

// Unknown routes get JSON instead of Express's default HTML page.
export const notFoundHandler: RequestHandler = (_req, res) => {
    const body: ErrorResponse = { error: { message: 'Route not found' } }
    res.status(404).json(body)
}

// Express recognizes an error handler by its four parameters, so `next` must stay.
export const errorHandler: ErrorRequestHandler = (err: unknown, _req, res, next) => {
    // If the response already started, only Express can safely end it.
    if (res.headersSent) {
        next(err)
        return
    }

    const { status, body } = toResponse(err)

    // Log unexpected failures on the server; the client only sees a generic message.
    // Not redacted yet: see README "Future considerations" before production.
    if (status >= 500) {
        console.error(err)
    }

    res.status(status).json(body)
}
