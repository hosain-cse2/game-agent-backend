import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TestContext } from 'node:test'
import { LlmError } from '../llm.errors'
import type { LlmErrorKind } from '../llm.errors'
import type { LlmRequest } from '../llm.types'
import { createGeminiProvider } from './gemini.provider'

// Fake credentials: these tests never reach the network.
const API_KEY = 'test-api-key-do-not-leak'
const MODEL = 'gemini-test-model'

const REQUEST: LlmRequest = {
    systemPrompt: 'You are GameAgent.',
    messages: [
        { role: 'user', content: 'Recommend an RPG' },
        { role: 'assistant', content: 'Try Elden Ring.' },
        { role: 'user', content: 'Something shorter?' },
    ],
    temperature: 1,
    maxOutputTokens: 1024,
}

const jsonResponse = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    })

// A typical successful Gemini response, including a thought part.
const successBody = {
    candidates: [
        {
            content: {
                role: 'model',
                parts: [
                    { text: 'Thinking about RPGs...', thought: true },
                    { text: 'Try ' },
                    { text: 'Hades.' },
                ],
            },
            finishReason: 'STOP',
            index: 0,
        },
    ],
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 4, totalTokenCount: 30 },
    modelVersion: 'gemini-test-model-001',
    responseId: 'abc',
}

// A body whose stream fails while being read, as when a connection drops
// or the timeout fires after the headers have arrived.
const failingBodyResponse = (error: Error): Response =>
    new Response(
        new ReadableStream({
            start: (controller) => controller.error(error),
        }),
        { status: 200 },
    )

// Replaces global fetch for one test; node:test restores it afterwards.
const mockFetch = (t: TestContext, result: Response | Error) =>
    t.mock.method(globalThis, 'fetch', () =>
        result instanceof Error ? Promise.reject(result) : Promise.resolve(result),
    )

// Returns what the provider passed to fetch. fetch also accepts URL/Request
// inputs and non-string bodies, so this checks the provider used plain strings.
const getSentRequest = (fetchMock: ReturnType<typeof mockFetch>) => {
    const [input, init] = fetchMock.mock.calls[0].arguments
    if (typeof input !== 'string' || typeof init?.body !== 'string') {
        throw new Error('Expected fetch to be called with a string URL and a string body')
    }
    const body: unknown = JSON.parse(init.body)
    return { url: input, init, body }
}

const generate = () => createGeminiProvider({ apiKey: API_KEY, model: MODEL }).generate(REQUEST)

// Asserts that generate() rejects with an LlmError with these properties,
// and that the error never contains the API key.
const assertRejectsWith = async (expected: {
    kind: LlmErrorKind
    retryable: boolean
    status?: number
    reason?: string
}) => {
    await assert.rejects(generate(), (error: unknown) => {
        assert.ok(error instanceof LlmError)
        assert.deepEqual(
            {
                kind: error.kind,
                retryable: error.retryable,
                status: error.status,
                reason: error.reason,
            },
            { status: undefined, reason: undefined, ...expected },
        )
        assert.doesNotMatch(`${error.message} ${error.stack ?? ''}`, new RegExp(API_KEY))
        return true
    })
}

describe('createGeminiProvider', () => {
    describe('successful generation', () => {
        it('returns the answer text without thought parts, plus model and usage', async (t) => {
            mockFetch(t, jsonResponse(successBody))

            assert.deepEqual(await generate(), {
                text: 'Try Hades.',
                model: 'gemini-test-model-001',
                usage: { inputTokens: 12, outputTokens: 4, totalTokens: 30 },
            })
        })

        it('falls back to the configured model and reports unknown usage when absent', async (t) => {
            const { candidates } = successBody
            mockFetch(t, jsonResponse({ candidates }))

            const response = await generate()
            assert.equal(response.model, MODEL)
            assert.equal(response.usage, undefined)
        })

        it('sends a Gemini request with the key in a header, never in the URL', async (t) => {
            const fetchMock = mockFetch(t, jsonResponse(successBody))
            await generate()

            assert.equal(fetchMock.mock.callCount(), 1)
            const { url, init, body } = getSentRequest(fetchMock)

            assert.equal(
                url,
                `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
            )
            assert.doesNotMatch(url, new RegExp(API_KEY))
            assert.equal(init.method, 'POST')
            assert.ok(init.signal instanceof AbortSignal)

            const headers = new Headers(init.headers)
            assert.equal(headers.get('x-goog-api-key'), API_KEY)
            assert.equal(headers.get('content-type'), 'application/json')

            assert.deepEqual(body, {
                system_instruction: { parts: [{ text: 'You are GameAgent.' }] },
                contents: [
                    { role: 'user', parts: [{ text: 'Recommend an RPG' }] },
                    { role: 'model', parts: [{ text: 'Try Elden Ring.' }] },
                    { role: 'user', parts: [{ text: 'Something shorter?' }] },
                ],
                generationConfig: { temperature: 1, maxOutputTokens: 1024 },
            })
        })

        it('omits system_instruction when there is no system prompt', async (t) => {
            const fetchMock = mockFetch(t, jsonResponse(successBody))
            await createGeminiProvider({ apiKey: API_KEY, model: MODEL }).generate({
                messages: [{ role: 'user', content: 'hi' }],
            })

            assert.deepEqual(getSentRequest(fetchMock).body, {
                contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
                generationConfig: {},
            })
        })
    })

    describe('output format', () => {
        const sentConfig = async (t: TestContext, outputFormat: LlmRequest['outputFormat']) => {
            const fetchMock = mockFetch(t, jsonResponse(successBody))
            await createGeminiProvider({ apiKey: API_KEY, model: MODEL }).generate({
                ...REQUEST,
                outputFormat,
            })
            return (getSentRequest(fetchMock).body as { generationConfig: unknown })
                .generationConfig
        }

        it('sends the schema unmodified as responseFormat, keeping the other settings', async (t) => {
            const schema = {
                type: 'object',
                properties: { query: { type: 'string' } },
                required: ['query'],
            }
            assert.deepEqual(await sentConfig(t, { type: 'json', schema }), {
                temperature: 1,
                maxOutputTokens: 1024,
                responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema } },
            })
        })

        it('sends no responseFormat for explicit free-form text', async (t) => {
            assert.deepEqual(await sentConfig(t, { type: 'text' }), {
                temperature: 1,
                maxOutputTokens: 1024,
            })
        })
    })

    describe('HTTP errors', () => {
        for (const status of [429, 500, 502, 503, 504]) {
            it(`classifies HTTP ${status} as retryable`, async (t) => {
                mockFetch(t, jsonResponse({ error: { message: 'busy' } }, status))
                await assertRejectsWith({ kind: 'http', retryable: true, status })
            })
        }

        for (const status of [400, 401, 403, 404]) {
            it(`classifies HTTP ${status} as not retryable`, async (t) => {
                mockFetch(t, jsonResponse({ error: { message: 'bad' } }, status))
                await assertRejectsWith({ kind: 'http', retryable: false, status })
            })
        }

        it('never includes the provider error body in the error', async (t) => {
            const providerMessage = 'API key not valid. Please pass a valid API key.'
            mockFetch(t, jsonResponse({ error: { code: 400, message: providerMessage } }, 400))

            await assert.rejects(generate(), (error: unknown) => {
                assert.ok(error instanceof LlmError)
                assert.equal(error.message, 'LLM request failed: http (HTTP 400)')
                assert.doesNotMatch(JSON.stringify({ ...error, message: error.message }), /API key/)
                return true
            })
        })
    })

    describe('invalid responses', () => {
        it('rejects a body that is not JSON', async (t) => {
            mockFetch(t, new Response('<html>Bad gateway</html>', { status: 200 }))
            await assertRejectsWith({ kind: 'invalid_response', retryable: false })
        })

        it('rejects a body that does not match the schema', async (t) => {
            mockFetch(t, jsonResponse({ candidates: 'not-an-array' }))
            await assertRejectsWith({ kind: 'invalid_response', retryable: false })
        })

        it('still rejects invalid answer content when usage metadata is valid', async (t) => {
            mockFetch(t, jsonResponse({ ...successBody, candidates: [{ finishReason: 42 }] }))
            await assertRejectsWith({ kind: 'invalid_response', retryable: false })
        })
    })

    describe('token usage', () => {
        const usageFrom = async (t: TestContext, usageMetadata: unknown) => {
            mockFetch(t, jsonResponse({ ...successBody, usageMetadata }))
            return (await generate()).usage
        }

        it('maps Gemini counts to provider-independent names', async (t) => {
            const usage = await usageFrom(t, {
                promptTokenCount: 120,
                candidatesTokenCount: 15,
                totalTokenCount: 135,
            })
            assert.deepEqual(usage, { inputTokens: 120, outputTokens: 15, totalTokens: 135 })
        })

        it('keeps the reported total even when it exceeds input + output', async (t) => {
            // Thinking tokens are part of Gemini's total but not of candidatesTokenCount.
            const usage = await usageFrom(t, {
                promptTokenCount: 12,
                candidatesTokenCount: 4,
                thoughtsTokenCount: 14,
                totalTokenCount: 30,
            })
            assert.deepEqual(usage, { inputTokens: 12, outputTokens: 4, totalTokens: 30 })
        })

        it('exposes no Gemini-specific usage fields', async (t) => {
            const usage = await usageFrom(t, {
                promptTokenCount: 1,
                candidatesTokenCount: 1,
                totalTokenCount: 2,
                thoughtsTokenCount: 0,
                promptTokensDetails: [{ modality: 'TEXT', tokenCount: 1 }],
            })
            assert.deepEqual(Object.keys(usage ?? {}).sort(), [
                'inputTokens',
                'outputTokens',
                'totalTokens',
            ])
        })

        const unknownUsageCases: [string, unknown][] = [
            ['a missing count', { promptTokenCount: 12, totalTokenCount: 30 }],
            ['an empty object', {}],
            [
                'a negative count',
                { promptTokenCount: 12, candidatesTokenCount: 4, totalTokenCount: -1 },
            ],
            [
                'a fractional count',
                { promptTokenCount: 1.5, candidatesTokenCount: 4, totalTokenCount: 30 },
            ],
            [
                'a string count',
                { promptTokenCount: '12', candidatesTokenCount: 4, totalTokenCount: 30 },
            ],
            ['null', null],
            ['a non-object', 'lots of tokens'],
        ]
        for (const [name, usageMetadata] of unknownUsageCases) {
            it(`reports unknown usage, not zero, for ${name}, and still returns the answer`, async (t) => {
                mockFetch(t, jsonResponse({ ...successBody, usageMetadata }))
                const response = await generate()
                assert.equal(response.text, 'Try Hades.')
                assert.equal(response.usage, undefined)
            })
        }
    })

    describe('incomplete generations', () => {
        it('rejects a response without candidates and reports the block reason', async (t) => {
            mockFetch(t, jsonResponse({ promptFeedback: { blockReason: 'SAFETY' } }))
            await assertRejectsWith({ kind: 'incomplete', retryable: false, reason: 'SAFETY' })
        })

        it('rejects a generation that stopped at MAX_TOKENS', async (t) => {
            mockFetch(t, jsonResponse({ candidates: [{ finishReason: 'MAX_TOKENS' }] }))
            await assertRejectsWith({ kind: 'incomplete', retryable: false, reason: 'MAX_TOKENS' })
        })

        it('rejects a generation without a finish reason', async (t) => {
            mockFetch(t, jsonResponse({ candidates: [{ content: { parts: [{ text: 'Hi' }] } }] }))
            await assertRejectsWith({ kind: 'incomplete', retryable: false })
        })

        it('drops a reason that does not look like an enum value', async (t) => {
            mockFetch(
                t,
                jsonResponse({ candidates: [{ finishReason: 'free text from provider' }] }),
            )
            await assertRejectsWith({ kind: 'incomplete', retryable: false })
        })
    })

    describe('empty generations', () => {
        const withParts = (parts: unknown[]) => ({
            candidates: [{ content: { parts }, finishReason: 'STOP' }],
        })

        it('rejects empty text', async (t) => {
            mockFetch(t, jsonResponse(withParts([{ text: '' }])))
            await assertRejectsWith({ kind: 'empty', retryable: false })
        })

        it('rejects whitespace-only text', async (t) => {
            mockFetch(t, jsonResponse(withParts([{ text: '  \n\t ' }])))
            await assertRejectsWith({ kind: 'empty', retryable: false })
        })

        it('rejects a response containing only thought parts', async (t) => {
            mockFetch(t, jsonResponse(withParts([{ text: 'Reasoning...', thought: true }])))
            await assertRejectsWith({ kind: 'empty', retryable: false })
        })
    })

    describe('usage of rejected answers', () => {
        const usageMetadata = { promptTokenCount: 12, candidatesTokenCount: 4, totalTokenCount: 30 }
        const USAGE = { inputTokens: 12, outputTokens: 4, totalTokens: 30 }
        const rejection = async (t: TestContext, body: object): Promise<LlmError> => {
            mockFetch(t, jsonResponse({ modelVersion: 'gemini-test-model-001', ...body }))
            const error: unknown = await generate().catch((caught: unknown) => caught)
            assert.ok(error instanceof LlmError)
            return error
        }

        const rejected: [string, object][] = [
            [
                'MAX_TOKENS',
                {
                    candidates: [
                        { content: { parts: [{ text: 'SECRET' }] }, finishReason: 'MAX_TOKENS' },
                    ],
                },
            ],
            ['SAFETY', { candidates: [{ finishReason: 'SAFETY' }] }],
            ['a blocked prompt', { promptFeedback: { blockReason: 'SAFETY' } }],
            ['empty text', { candidates: [{ finishReason: 'STOP' }] }],
        ]
        for (const [name, body] of rejected) {
            it(`keeps the model and usage, but not the text, for ${name}`, async (t) => {
                const error = await rejection(t, { ...body, usageMetadata })
                assert.deepEqual(error.inference, { model: 'gemini-test-model-001', usage: USAGE })
                assert.doesNotMatch(`${error.stack} ${JSON.stringify(error)}`, /SECRET/)
            })
        }

        it('leaves unreported usage unknown, never zero', async (t) => {
            const error = await rejection(t, { candidates: [{ finishReason: 'MAX_TOKENS' }] })
            assert.deepEqual(error.inference, { model: 'gemini-test-model-001', usage: undefined })
        })

        it('has no inference metadata when there was no answer', async (t) => {
            mockFetch(t, jsonResponse({}, 503))
            await assert.rejects(generate(), { kind: 'http', inference: undefined })
        })
    })

    describe('timeouts and network failures', () => {
        it('classifies a timeout before the response as a retryable timeout', async (t) => {
            mockFetch(t, new DOMException('The operation timed out.', 'TimeoutError'))
            await assertRejectsWith({ kind: 'timeout', retryable: true })
        })

        it('classifies a connection failure as a retryable network error', async (t) => {
            mockFetch(t, new TypeError('fetch failed'))
            await assertRejectsWith({ kind: 'network', retryable: true })
        })

        it('classifies a timeout while reading the body as a timeout', async (t) => {
            mockFetch(t, failingBodyResponse(new DOMException('timed out', 'TimeoutError')))
            await assertRejectsWith({ kind: 'timeout', retryable: true })
        })

        it('classifies a dropped connection while reading the body as a network error', async (t) => {
            mockFetch(t, failingBodyResponse(new TypeError('terminated')))
            await assertRejectsWith({ kind: 'network', retryable: true })
        })
    })
})
