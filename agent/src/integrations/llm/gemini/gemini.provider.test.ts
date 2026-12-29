import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TestContext } from 'node:test'
import { LlmError } from '../llm.errors'
import type { LlmErrorKind } from '../llm.errors'
import type { LlmRequest } from '../llm.types'
import { getToolCalls } from '../llm.types'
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

// Returns the Request that was passed to fetch, with its parsed JSON body.
const getSentRequest = async (fetchMock: ReturnType<typeof mockFetch>) => {
    const [input] = fetchMock.mock.calls[0].arguments
    if (!(input instanceof Request)) {
        throw new Error('Expected fetch to be called with a Request')
    }
    const body: unknown = await input.clone().json()
    return { url: input.url, request: input, body }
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
            const { url, request, body } = await getSentRequest(fetchMock)

            assert.equal(
                url,
                `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
            )
            assert.doesNotMatch(url, new RegExp(API_KEY))
            assert.equal(request.method, 'POST')
            assert.equal(request.headers.get('x-goog-api-key'), API_KEY)
            assert.equal(request.headers.get('content-type'), 'application/json')

            // The system prompt, then the conversation in order, with Gemini's roles.
            assert.deepEqual(body, {
                systemInstruction: { parts: [{ text: 'You are GameAgent.' }] },
                contents: [
                    { role: 'user', parts: [{ text: 'Recommend an RPG' }] },
                    { role: 'model', parts: [{ text: 'Try Elden Ring.' }] },
                    { role: 'user', parts: [{ text: 'Something shorter?' }] },
                ],
                generationConfig: { temperature: 1, maxOutputTokens: 1024, candidateCount: 1 },
            })
        })

        it('omits the system instruction when there is no system prompt', async (t) => {
            const fetchMock = mockFetch(t, jsonResponse(successBody))
            await createGeminiProvider({ apiKey: API_KEY, model: MODEL }).generate({
                messages: [{ role: 'user', content: 'hi' }],
            })

            assert.deepEqual((await getSentRequest(fetchMock)).body, {
                contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
                generationConfig: { candidateCount: 1 },
            })
        })
    })

    describe('tool calling', () => {
        const provider = () => createGeminiProvider({ apiKey: API_KEY, model: MODEL })
        const TOOL = {
            name: 'calculate',
            description: 'Calculates.',
            parameters: { type: 'object', properties: { a: { type: 'number' } }, required: ['a'] },
        }
        const sentBody = async (t: TestContext, request: Partial<LlmRequest>) => {
            const fetchMock = mockFetch(t, jsonResponse(successBody))
            await provider().generate({ ...REQUEST, ...request })
            return (await getSentRequest(fetchMock)).body as Record<string, unknown>
        }
        const modelTurn = (parts: unknown[], usageMetadata?: unknown) => ({
            candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }],
            usageMetadata,
            modelVersion: 'gemini-test-model-001',
        })

        it('declares tools through bindTools and maps every tool choice to a Gemini mode', async (t) => {
            for (const [toolChoice, mode] of [
                ['auto', 'AUTO'],
                ['required', 'ANY'],
                ['none', 'NONE'],
            ] as const) {
                const body = await sentBody(t, { tools: [TOOL], toolChoice })
                assert.deepEqual(body.tools, [
                    {
                        functionDeclarations: [
                            {
                                name: 'calculate',
                                description: 'Calculates.',
                                parameters: TOOL.parameters,
                            },
                        ],
                    },
                ])
                assert.deepEqual(body.toolConfig, { functionCallingConfig: { mode } })
            }
        })

        it("leaves the tool choice to Gemini's default (AUTO) when none is given", async (t) => {
            const body = await sentBody(t, { tools: [TOOL] })
            assert.equal('toolConfig' in body, false)
        })

        it('binds local and MCP JSON Schemas together, keeping order and constraints', async (t) => {
            // As the registry builds them: context first, from Zod and from an MCP server.
            const context = { type: 'string', description: 'What this call is for.' }
            const local = {
                name: 'calculate',
                description: 'Calculates.',
                parameters: {
                    type: 'object',
                    properties: {
                        context,
                        operation: { type: 'string', enum: ['add', 'subtract'] },
                        numbers: {
                            type: 'array',
                            items: { type: 'number' },
                            minItems: 2,
                            maxItems: 100,
                            description: 'The numbers.',
                        },
                    },
                    required: ['context', 'operation', 'numbers'],
                    additionalProperties: false,
                },
            }
            const mcp = {
                name: 'searchGames',
                description: 'Searches games.',
                parameters: {
                    type: 'object',
                    properties: {
                        context,
                        genre: { type: 'string', minLength: 1, description: 'Genre.' },
                        limit: { type: 'integer', minimum: 1, maximum: 10 },
                    },
                    required: ['context', 'genre', 'limit'],
                },
            }

            const body = await sentBody(t, { tools: [local, mcp], toolChoice: 'auto' })

            // Gemini's `parameters` keep every constraint these tools use; only
            // keywords Gemini doesn't support, such as additionalProperties, are dropped.
            const { additionalProperties: _dropped, ...localParameters } = local.parameters
            assert.deepEqual(body.tools, [
                {
                    functionDeclarations: [
                        { ...local, parameters: localParameters },
                        { ...mcp, parameters: mcp.parameters },
                    ],
                },
            ])
            const [declaration] = (
                body.tools as { functionDeclarations: { parameters: { properties: object } }[] }[]
            )[0].functionDeclarations
            assert.deepEqual(Object.keys(declaration.parameters.properties), [
                'context',
                'operation',
                'numbers',
            ])
        })

        it('fails before sending anything for a schema Gemini cannot express', async (t) => {
            const fetchMock = mockFetch(t, jsonResponse(successBody))
            const tools = [
                {
                    name: 'linked',
                    description: 'Uses a reference.',
                    parameters: { type: 'object', properties: { a: { $ref: '#/$defs/a' } } },
                },
            ]
            await assert.rejects(
                provider().generate({ ...REQUEST, tools }),
                (error: unknown) => !(error instanceof LlmError) && /\$ref/.test(String(error)),
            )
            assert.equal(fetchMock.mock.callCount(), 0)
        })

        it('sends neither tools nor toolConfig without tools', async (t) => {
            for (const request of [{}, { tools: [], toolChoice: 'auto' as const }]) {
                const body = await sentBody(t, request)
                assert.equal('tools' in body, false)
                assert.equal('toolConfig' in body, false)
            }
        })

        it('parses several function calls, keeping their order, the text and Gemini ids', async (t) => {
            mockFetch(
                t,
                jsonResponse(
                    modelTurn(
                        [
                            { text: 'thinking', thought: true },
                            { text: 'Let me calculate. ' },
                            {
                                functionCall: { id: 'g-1', name: 'calculate', args: { a: 1 } },
                                thoughtSignature: 'SIG',
                            },
                            { functionCall: { name: 'calculate', args: { a: 2 } } },
                        ],
                        { promptTokenCount: 5, candidatesTokenCount: 6, totalTokenCount: 11 },
                    ),
                ),
            )

            const response = await provider().generate(REQUEST)

            assert.equal(response.text, 'Let me calculate. ')
            assert.deepEqual(response.usage, { inputTokens: 5, outputTokens: 6, totalTokens: 11 })
            const [text, first, second] = response.toolCallMessage?.parts ?? []
            assert.deepEqual(text, { type: 'text', text: 'Let me calculate. ' })
            assert.deepEqual(first, {
                type: 'tool_call',
                toolCall: { id: 'g-1', name: 'calculate', arguments: { a: 1 } },
            })
            // No id from Gemini: LangChain makes up a unique one.
            assert.ok(second?.type === 'tool_call')
            assert.match(second.toolCall.id, /^lc-tool-call-/)
            assert.deepEqual(second.toolCall, {
                id: second.toolCall.id,
                name: 'calculate',
                arguments: { a: 2 },
            })
        })

        it('accepts a turn with only a function call, without text', async (t) => {
            mockFetch(t, jsonResponse(modelTurn([{ functionCall: { name: 'calculate' } }])))
            const response = await provider().generate(REQUEST)
            assert.equal(response.text, '')
            const [call] = getToolCalls(
                response.toolCallMessage ?? { role: 'assistant', parts: [] },
            )
            assert.deepEqual(call, { id: call?.id, name: 'calculate', arguments: {} })
        })

        it('still rejects a malformed function call or a stop other than STOP', async (t) => {
            mockFetch(
                t,
                jsonResponse({ candidates: [{ finishReason: 'MALFORMED_FUNCTION_CALL' }] }),
            )
            await assertRejectsWith({
                kind: 'incomplete',
                retryable: false,
                reason: 'MALFORMED_FUNCTION_CALL',
            })
        })

        it('rejects a function call without a name as an invalid response', async (t) => {
            mockFetch(t, jsonResponse(modelTurn([{ functionCall: { args: {} } }])))
            await assertRejectsWith({ kind: 'invalid_response', retryable: false })
        })

        it('sends the model turn back unchanged, then all results in one content', async (t) => {
            const rawParts = [
                { text: 'thinking', thought: true, thoughtSignature: 'SIG-0' },
                {
                    functionCall: { id: 'g-1', name: 'calculate', args: { a: 1 } },
                    thoughtSignature: 'SIG-1',
                },
                { functionCall: { name: 'calculate', args: { a: 2 } } },
            ]
            mockFetch(t, jsonResponse(modelTurn(rawParts)))
            const first = await provider().generate(REQUEST)
            const toolCallMessage = first.toolCallMessage
            assert.ok(toolCallMessage)
            const generatedId = getToolCalls(toolCallMessage)[1]?.id ?? ''
            t.mock.restoreAll()

            const body = await sentBody(t, {
                messages: [
                    ...REQUEST.messages,
                    toolCallMessage,
                    {
                        role: 'tool',
                        results: [
                            { toolCallId: 'g-1', name: 'calculate', output: { result: 1 } },
                            {
                                toolCallId: generatedId,
                                name: 'calculate',
                                output: { error: { code: 'invalid_arguments', message: 'Bad' } },
                            },
                        ],
                    },
                ],
            })

            assert.deepEqual((body.contents as unknown[]).slice(-2), [
                { role: 'model', parts: rawParts },
                // LangChain sends each tool output as a JSON string under `result`.
                {
                    role: 'user',
                    parts: [
                        {
                            functionResponse: {
                                name: 'calculate',
                                id: 'g-1',
                                response: { result: JSON.stringify({ result: 1 }) },
                            },
                        },
                        // The made-up id is never sent to Gemini.
                        {
                            functionResponse: {
                                name: 'calculate',
                                response: {
                                    result: JSON.stringify({
                                        error: { code: 'invalid_arguments', message: 'Bad' },
                                    }),
                                },
                            },
                        },
                    ],
                },
            ])
        })

        it('rebuilds a tool call message that has no provider state', async (t) => {
            const body = await sentBody(t, {
                messages: [
                    {
                        role: 'assistant',
                        parts: [
                            { type: 'text', text: 'Hi' },
                            {
                                type: 'tool_call',
                                toolCall: { id: 'x', name: 'calculate', arguments: { a: 1 } },
                            },
                        ],
                    },
                ],
            })
            assert.deepEqual(body.contents, [
                {
                    role: 'model',
                    parts: [
                        { text: 'Hi' },
                        {
                            functionCall: { id: 'x', name: 'calculate', args: { a: 1 } },
                            // Gemini 3 rejects unsigned calls, so LangChain adds Google's
                            // placeholder signature.
                            thoughtSignature: 'skip_thought_signature_validator',
                        },
                    ],
                },
            ])
        })

        it('refuses provider state it did not create, before calling Gemini', async (t) => {
            const fetchMock = mockFetch(t, jsonResponse(successBody))
            await assert.rejects(
                provider().generate({
                    messages: [{ role: 'assistant', parts: [], providerState: 'not parts' }],
                }),
                /invalid provider state/,
            )
            assert.equal(fetchMock.mock.callCount(), 0)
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

        it('sends exactly one request: no hidden retries', async (t) => {
            const fetchMock = mockFetch(t, jsonResponse({ error: { message: 'busy' } }, 503))
            await assertRejectsWith({ kind: 'http', retryable: true, status: 503 })
            assert.equal(fetchMock.mock.callCount(), 1)
        })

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
            ['empty text', { candidates: [{ finishReason: 'STOP' }] }],
        ]
        for (const [name, body] of rejected) {
            it(`keeps the model and usage, but not the text, for ${name}`, async (t) => {
                const error = await rejection(t, { ...body, usageMetadata })
                assert.deepEqual(error.inference, { model: 'gemini-test-model-001', usage: USAGE })
                assert.doesNotMatch(`${error.stack} ${JSON.stringify(error)}`, /SECRET/)
            })
        }

        it('has no usage for a blocked prompt: LangChain rejects it before reading usage', async (t) => {
            const error = await rejection(t, {
                promptFeedback: { blockReason: 'SAFETY' },
                usageMetadata,
            })
            assert.equal(error.kind, 'incomplete')
            assert.equal(error.inference, undefined)
        })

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
            mockFetch(t, new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') }))
            await assertRejectsWith({ kind: 'network', retryable: true })
        })

        it('classifies a timeout while reading the body as a timeout', async (t) => {
            mockFetch(t, failingBodyResponse(new DOMException('timed out', 'TimeoutError')))
            await assertRejectsWith({ kind: 'timeout', retryable: true })
        })

        it('classifies a dropped connection while reading the body as a network error', async (t) => {
            mockFetch(
                t,
                failingBodyResponse(new TypeError('terminated', { cause: new Error('closed') })),
            )
            await assertRejectsWith({ kind: 'network', retryable: true })
        })

        it('passes fetch a signal that also follows the caller signal', async (t) => {
            const fetchMock = mockFetch(t, jsonResponse(successBody))
            const caller = new AbortController()
            const provider = createGeminiProvider({ apiKey: API_KEY, model: MODEL })

            await provider.generate({ ...REQUEST, signal: caller.signal })

            const sent = (await getSentRequest(fetchMock)).request.signal
            assert.notEqual(sent, caller.signal) // combined with the 45 s timeout
            assert.equal(sent.aborted, false)
            caller.abort()
            assert.equal(sent.aborted, true)
        })

        it('reports a caller deadline that has passed as a retryable timeout, without a request', async (t) => {
            const fetchMock = mockFetch(t, jsonResponse(successBody))
            const deadline = AbortSignal.timeout(0)
            await new Promise((resolve) => setTimeout(resolve, 5))
            const provider = createGeminiProvider({ apiKey: API_KEY, model: MODEL })

            await assert.rejects(provider.generate({ ...REQUEST, signal: deadline }), (error) => {
                assert.ok(error instanceof LlmError)
                assert.equal(error.kind, 'timeout')
                assert.equal(error.retryable, true)
                return true
            })
            assert.equal(fetchMock.mock.callCount(), 0)
        })
    })
})
