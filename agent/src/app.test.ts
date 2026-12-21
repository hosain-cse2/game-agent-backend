import assert from 'node:assert/strict'
import { once } from 'node:events'
import { after, before, beforeEach, describe, it } from 'node:test'
import express from 'express'
import type { Express } from 'express'
import { z } from 'zod'
import { createApp } from './app'
import { errorHandler } from './core/errors/error-handler'
import { MAX_MESSAGE_LENGTH } from './features/chat/chat.schema'
import { MESSAGE_TOO_LONG, SYSTEM_PROMPT } from './features/chat/chat.service'
import type { ContextConfig } from './features/chat/context.config'
import { createConversationStore } from './features/chat/conversation.store'
import { LlmError } from './integrations/llm/llm.errors'
import type { LlmProvider, LlmRequest, LlmResponse } from './integrations/llm/llm.types'

const ALLOWED_ORIGIN = 'http://localhost:5173'
const OTHER_ORIGIN = 'http://evil.example'
const UNKNOWN_CONVERSATION_ID = '550e8400-e29b-41d4-a716-446655440000'

// A fake LLM provider: answers with `nextResult` and records every request.
// A pending promise as `nextResult` keeps a request in flight.
// The tests never call a real LLM. Usage is included so the strict contract
// check below proves token usage never leaks into the public response.
const FAKE_RESPONSE: LlmResponse = {
    text: 'Try Hades.',
    model: 'fake-model',
    usage: { inputTokens: 10, outputTokens: 3, totalTokens: 20 },
}
let nextResult: LlmResponse | Error | Promise<LlmResponse> = FAKE_RESPONSE
const llmRequests: LlmRequest[] = []
const fakeLlmProvider: LlmProvider = {
    generate: (request) => {
        llmRequests.push(request)
        return nextResult instanceof Error
            ? Promise.reject(nextResult)
            : Promise.resolve(nextResult)
    },
}

// The agreed response contract, checked strictly: no missing or extra fields.
const chatResponseSchema = z.strictObject({
    conversationId: z.uuid(),
    message: z.strictObject({
        id: z.uuid(),
        role: z.literal('assistant'),
        content: z.string(),
        createdAt: z.iso.datetime(),
    }),
})

// Starts the app on a random free port and returns its URL.
const startServer = async (app: Express) => {
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') {
        throw new Error('Expected the server to listen on a TCP port')
    }
    const close = () => {
        server.closeAllConnections()
        server.close()
    }
    return { baseUrl: `http://127.0.0.1:${address.port}`, close }
}

describe('API', () => {
    let baseUrl = ''
    let close = () => {}

    before(async () => {
        const app = createApp({
            corsOrigin: ALLOWED_ORIGIN,
            llmProvider: fakeLlmProvider,
            conversationStore: createConversationStore(),
            logger: { info: () => {} },
        })
        ;({ baseUrl, close } = await startServer(app))
    })

    after(() => close())

    beforeEach(() => {
        nextResult = FAKE_RESPONSE
        llmRequests.length = 0
    })

    const postChat = (body: string, headers: Record<string, string> = {}) =>
        fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body,
        })

    // Sends a valid JSON body and returns the status and parsed response.
    const sendMessage = async (payload: unknown) => {
        const res = await postChat(JSON.stringify(payload))
        const body: unknown = await res.json()
        return { status: res.status, body }
    }

    describe('GET /health', () => {
        it('still reports ok', async () => {
            const res = await fetch(`${baseUrl}/health`)
            assert.equal(res.status, 200)
            assert.deepEqual(await res.json(), { status: 'ok' })
        })
    })

    describe('POST /api/chat', () => {
        it('returns the generated assistant message matching the contract', async () => {
            const { status, body } = await sendMessage({ message: 'Recommend an RPG game' })

            assert.equal(status, 200)
            const { message } = chatResponseSchema.parse(body)
            assert.equal(message.content, 'Try Hades.')
        })

        it('sends the trimmed message to the LLM provider', async () => {
            await sendMessage({ message: '   hello   ' })
            assert.equal(llmRequests.length, 1)
            assert.deepEqual(llmRequests[0].messages, [{ role: 'user', content: 'hello' }])
        })

        it('never calls the LLM provider for invalid requests', async () => {
            const invalidBodies = [
                JSON.stringify({ message: '   ' }),
                JSON.stringify({}),
                JSON.stringify({ message: 42 }),
                JSON.stringify(['hi']),
                JSON.stringify({ message: 'a'.repeat(MAX_MESSAGE_LENGTH + 1) }),
                JSON.stringify({ message: 'a'.repeat(33 * 1024) }),
                '{"message": "hi"',
                JSON.stringify({ message: 'hi', conversationId: 'not-a-uuid' }),
                JSON.stringify({ message: 'hi', conversationId: UNKNOWN_CONVERSATION_ID }),
            ]
            for (const body of invalidBodies) {
                const res = await postChat(body)
                assert.ok(res.status >= 400 && res.status < 500, `expected 4xx, got ${res.status}`)
                await res.body?.cancel()
            }
            assert.equal(llmRequests.length, 0)
        })

        it('accepts a message of exactly the maximum length', async () => {
            const { status } = await sendMessage({ message: 'a'.repeat(MAX_MESSAGE_LENGTH) })
            assert.equal(status, 200)
        })

        it('rejects a whitespace-only message', async () => {
            const { status, body } = await sendMessage({ message: '   \n\t ' })
            assert.equal(status, 400)
            assert.deepEqual(body, {
                error: {
                    message: 'Invalid request body',
                    details: [{ path: 'message', message: 'message must not be empty' }],
                },
            })
        })

        it('rejects a message over the maximum length', async () => {
            const { status, body } = await sendMessage({
                message: 'a'.repeat(MAX_MESSAGE_LENGTH + 1),
            })
            assert.equal(status, 400)
            assert.deepEqual(body, {
                error: {
                    message: 'Invalid request body',
                    details: [
                        {
                            path: 'message',
                            message: `message must be at most ${MAX_MESSAGE_LENGTH} characters`,
                        },
                    ],
                },
            })
        })

        it('rejects a body without a message', async () => {
            const { status, body } = await sendMessage({ text: 'hi' })
            assert.equal(status, 400)
            assert.deepEqual(body, {
                error: {
                    message: 'Invalid request body',
                    details: [{ path: 'message', message: 'message is required' }],
                },
            })
        })

        it('rejects a non-string message', async () => {
            const { status, body } = await sendMessage({ message: 42 })
            assert.equal(status, 400)
            assert.deepEqual(body, {
                error: {
                    message: 'Invalid request body',
                    details: [{ path: 'message', message: 'message must be a string' }],
                },
            })
        })

        it('rejects a body that is not a JSON object', async () => {
            const { status, body } = await sendMessage(['hi'])
            assert.equal(status, 400)
            assert.deepEqual(body, {
                error: {
                    message: 'Invalid request body',
                    details: [{ path: '', message: 'Request body must be a JSON object' }],
                },
            })
        })

        it('rejects malformed JSON without leaking parser details', async () => {
            const res = await postChat('{"message": "hi"')
            assert.equal(res.status, 400)
            assert.deepEqual(await res.json(), {
                error: { message: 'Malformed JSON in request body' },
            })
        })

        it('rejects a body larger than 32kb', async () => {
            const res = await postChat(JSON.stringify({ message: 'a'.repeat(33 * 1024) }))
            assert.equal(res.status, 413)
            assert.deepEqual(await res.json(), { error: { message: 'Request body is too large' } })
        })
    })

    describe('conversations', () => {
        // Sends a message and returns the parsed, contract-checked response.
        const chat = async (payload: { message: string; conversationId?: string }) => {
            const { status, body } = await sendMessage(payload)
            assert.equal(status, 200)
            return chatResponseSchema.parse(body)
        }

        it('starts a new conversation for each request without a conversationId', async () => {
            const first = await chat({ message: 'hi' })
            const second = await chat({ message: 'hi' })
            assert.notEqual(first.conversationId, second.conversationId)
        })

        it('continues an existing conversation with its full history', async () => {
            const { conversationId } = await chat({ message: 'My favourite game is Hades.' })

            const response = await chat({ conversationId, message: 'What is my favourite game?' })

            assert.equal(response.conversationId, conversationId)
            assert.deepEqual(llmRequests[1].messages, [
                { role: 'user', content: 'My favourite game is Hades.' },
                { role: 'assistant', content: 'Try Hades.' },
                { role: 'user', content: 'What is my favourite game?' },
            ])
        })

        it('rejects an invalid conversationId with 400', async () => {
            const { status, body } = await sendMessage({ message: 'hi', conversationId: 'abc' })
            assert.equal(status, 400)
            assert.deepEqual(body, {
                error: {
                    message: 'Invalid request body',
                    details: [{ path: 'conversationId', message: 'conversationId must be a UUID' }],
                },
            })
        })

        it('returns 404 for an unknown conversationId instead of starting a new one', async () => {
            const { status, body } = await sendMessage({
                message: 'hi',
                conversationId: UNKNOWN_CONVERSATION_ID,
            })
            assert.equal(status, 404)
            assert.deepEqual(body, { error: { message: 'Conversation not found' } })
            assert.equal(llmRequests.length, 0)
        })

        it('returns 409 while the same conversation is still waiting for a reply', async () => {
            const { conversationId } = await chat({ message: 'hi' })

            let release: (value: LlmResponse) => void = () => {}
            nextResult = new Promise<LlmResponse>((resolve) => {
                release = resolve
            })
            const first = postChat(JSON.stringify({ conversationId, message: 'first' }))
            // Wait until the first request has reached the (held) LLM.
            for (let i = 0; i < 200 && llmRequests.length < 2; i++) {
                await new Promise((resolve) => setTimeout(resolve, 5))
            }
            assert.equal(llmRequests.length, 2)

            const { status, body } = await sendMessage({ conversationId, message: 'second' })
            assert.equal(status, 409)
            assert.deepEqual(body, {
                error: {
                    message:
                        'This conversation is still waiting for a reply. Please try again shortly.',
                },
            })

            release(FAKE_RESPONSE)
            assert.equal((await first).status, 200)
            // The conversation is free again afterwards.
            nextResult = FAKE_RESPONSE
            await chat({ conversationId, message: 'third' })
        })
    })

    describe('unknown routes', () => {
        it('returns a JSON 404 for an unknown path', async () => {
            const res = await fetch(`${baseUrl}/does-not-exist`)
            assert.equal(res.status, 404)
            assert.deepEqual(await res.json(), { error: { message: 'Route not found' } })
        })

        it('returns a JSON 404 for an unsupported method on a known path', async () => {
            const res = await fetch(`${baseUrl}/api/chat`)
            assert.equal(res.status, 404)
            assert.deepEqual(await res.json(), { error: { message: 'Route not found' } })
        })
    })

    describe('CORS', () => {
        const preflight = (origin: string) =>
            fetch(`${baseUrl}/api/chat`, {
                method: 'OPTIONS',
                headers: {
                    Origin: origin,
                    'Access-Control-Request-Method': 'POST',
                    'Access-Control-Request-Headers': 'content-type',
                },
            })

        it('allows the preflight from the configured origin', async () => {
            const res = await preflight(ALLOWED_ORIGIN)
            assert.equal(res.status, 204)
            assert.equal(res.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN)
            assert.match(res.headers.get('access-control-allow-methods') ?? '', /POST/)
            assert.match(res.headers.get('access-control-allow-headers') ?? '', /content-type/i)
        })

        it('does not allow the preflight from another origin', async () => {
            const res = await preflight(OTHER_ORIGIN)
            assert.equal(res.headers.get('access-control-allow-origin'), null)
        })

        it('allows the actual request from the configured origin', async () => {
            const res = await postChat(JSON.stringify({ message: 'hi' }), {
                Origin: ALLOWED_ORIGIN,
            })
            assert.equal(res.status, 200)
            assert.equal(res.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN)
        })

        it('does not allow the actual request from another origin', async () => {
            const res = await postChat(JSON.stringify({ message: 'hi' }), { Origin: OTHER_ORIGIN })
            assert.equal(res.headers.get('access-control-allow-origin'), null)
        })
    })

    describe('LLM failures', () => {
        const TIMEOUT = 'The assistant took too long to respond. Please try again.'
        const UNAVAILABLE = 'The assistant is temporarily unavailable. Please try again.'
        const FAILED = "The assistant couldn't generate a response."

        const cases = [
            {
                error: new LlmError({ kind: 'timeout', retryable: true }),
                status: 504,
                message: TIMEOUT,
            },
            {
                error: new LlmError({ kind: 'network', retryable: true }),
                status: 503,
                message: UNAVAILABLE,
            },
            {
                error: new LlmError({ kind: 'http', retryable: true, status: 429 }),
                status: 503,
                message: UNAVAILABLE,
            },
            {
                error: new LlmError({ kind: 'http', retryable: false, status: 401 }),
                status: 502,
                message: FAILED,
            },
            {
                error: new LlmError({ kind: 'invalid_response', retryable: false }),
                status: 502,
                message: FAILED,
            },
            {
                error: new LlmError({ kind: 'incomplete', retryable: false, reason: 'MAX_TOKENS' }),
                status: 502,
                message: FAILED,
            },
            {
                error: new LlmError({ kind: 'empty', retryable: false }),
                status: 502,
                message: FAILED,
            },
            // Tool results outgrew the budget: not the user's fault, so not a 400.
            {
                error: new LlmError({ kind: 'context_limit', retryable: false }),
                status: 502,
                message: FAILED,
            },
        ]

        for (const { error, status, message } of cases) {
            it(`maps "${error.message}" to ${status} with a safe message`, async (t) => {
                const logged = t.mock.method(console, 'error', () => {})
                nextResult = error

                const res = await postChat(JSON.stringify({ message: 'hi' }))
                const text = await res.text()

                assert.equal(res.status, status)
                assert.deepEqual(JSON.parse(text), { error: { message } })
                // No internal diagnostics in the client response.
                assert.doesNotMatch(text, /LLM request failed|HTTP \d|MAX_TOKENS|retryable|kind/)

                // The server log gets sanitized diagnostics only.
                assert.equal(logged.mock.callCount(), 1)
                assert.deepEqual(logged.mock.calls[0].arguments, [
                    'LLM request failed',
                    {
                        kind: error.kind,
                        upstreamStatus: error.status,
                        retryable: error.retryable,
                        reason: error.reason,
                    },
                ])
            })
        }

        for (const usage of [{ inputTokens: 27, outputTokens: 16, totalTokens: 43 }, undefined]) {
            it(`logs ${usage ? 'the' : 'unreported'} usage when an answer was generated but unusable`, async (t) => {
                const logged = t.mock.method(console, 'error', () => {})
                nextResult = new LlmError({
                    kind: 'schema_mismatch',
                    retryable: false,
                    inference: { model: 'fake-model', usage },
                })

                const res = await postChat(JSON.stringify({ message: 'hi' }))

                assert.equal(res.status, 502)
                assert.deepEqual(await res.json(), { error: { message: FAILED } })
                assert.deepEqual(logged.mock.calls[0].arguments, [
                    'LLM request failed',
                    {
                        kind: 'schema_mismatch',
                        upstreamStatus: undefined,
                        retryable: false,
                        reason: undefined,
                        model: 'fake-model',
                        usage: usage ?? 'unreported',
                    },
                ])
            })
        }

        it('keeps CORS headers on LLM error responses so the browser can read them', async (t) => {
            t.mock.method(console, 'error', () => {})
            nextResult = new LlmError({ kind: 'timeout', retryable: true })

            const res = await postChat(JSON.stringify({ message: 'hi' }), {
                Origin: ALLOWED_ORIGIN,
            })
            assert.equal(res.status, 504)
            assert.equal(res.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN)
            await res.body?.cancel()
        })
    })
})

describe('errorHandler', () => {
    it('hides unexpected errors behind a generic 500 and logs them', async (t) => {
        const logged = t.mock.method(console, 'error', () => {})

        // A throwaway app with a route that fails unexpectedly.
        const app = express()
        app.get('/boom', () => {
            throw new Error('database password is hunter2')
        })
        app.use(errorHandler)
        const { baseUrl, close } = await startServer(app)
        t.after(close)

        const res = await fetch(`${baseUrl}/boom`)
        const text = await res.text()

        assert.equal(res.status, 500)
        assert.deepEqual(JSON.parse(text), { error: { message: 'Internal server error' } })
        assert.doesNotMatch(text, /hunter2|at .*\.ts/)
        assert.equal(logged.mock.callCount(), 1)
    })
})

describe('context budget', () => {
    // 1 character = 1 estimated token: room for the system prompt plus a 2-character message.
    const smallContext: ContextConfig = {
        inputTokenBudget: SYSTEM_PROMPT.length + 2,
        charactersPerToken: 1,
        messageOverheadTokens: 0,
        safetyMargin: 0,
    }
    const build = (contextConfig: ContextConfig) =>
        createApp({
            corsOrigin: ALLOWED_ORIGIN,
            llmProvider: fakeLlmProvider,
            conversationStore: createConversationStore(),
            logger: { info: () => {} },
            contextConfig,
        })

    it('answers a message that fits with the unchanged response contract', async (t) => {
        nextResult = FAKE_RESPONSE
        const { baseUrl, close } = await startServer(build(smallContext))
        t.after(close)

        const res = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'hi' }),
        })

        assert.equal(res.status, 200)
        chatResponseSchema.parse(await res.json())
    })

    it('rejects a message over the budget with 400 in the usual error shape, without calling the LLM', async (t) => {
        llmRequests.length = 0
        const { baseUrl, close } = await startServer(build(smallContext))
        t.after(close)

        const res = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'too long' }),
        })
        const text = await res.text()

        assert.equal(res.status, 400)
        assert.deepEqual(JSON.parse(text), { error: { message: MESSAGE_TOO_LONG } })
        assert.ok(!text.includes(SYSTEM_PROMPT))
        assert.equal(llmRequests.length, 0)
    })

    it('refuses to build the app with an invalid context configuration', () => {
        assert.throws(
            () => build({ ...smallContext, charactersPerToken: 0 }),
            /Invalid context configuration/,
        )
    })
})
