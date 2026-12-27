import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { z } from 'zod'
import { createGeminiProvider } from '../../integrations/llm/gemini/gemini.provider'
import type { LlmMessage } from '../../integrations/llm/llm.types'
import { generateStructured, toJsonOutputFormat } from '../../integrations/llm/structured-output'
import type { ContextConfig } from './context.config'
import type { ContextSelectionInput } from './context.selector'
import { selectContext } from './context.selector'

// 1 character = 1 estimated token, no overhead, no margin: the effective budget
// equals inputTokenBudget, and every size below is just a string length.
const config = (inputTokenBudget: number): ContextConfig => ({
    inputTokenBudget,
    charactersPerToken: 1,
    messageOverheadTokens: 0,
    safetyMargin: 0,
})

// A message of exactly `tokens` characters, starting with a readable label.
const text = (label: string, tokens: number): string => label.padEnd(tokens, '.')
const user = (label: string, tokens = 10): LlmMessage => ({
    role: 'user',
    content: text(label, tokens),
})
const assistant = (label: string, tokens = 10): LlmMessage => ({
    role: 'assistant',
    content: text(label, tokens),
})
// A complete historical turn of 20 tokens by default.
const turn = (n: number, userTokens = 10, assistantTokens = 10): LlmMessage[] => [
    user(`U${n}`, userTokens),
    assistant(`A${n}`, assistantTokens),
]

const SYSTEM = text('SYS', 10)
const CURRENT = user('NOW', 10)

// Mandatory context in these tests: system (10) + current message (10) = 20.
const select = (
    history: LlmMessage[],
    budget: number,
    overrides: Partial<ContextSelectionInput> = {},
) =>
    selectContext({
        history,
        systemPrompt: SYSTEM,
        userMessage: CURRENT,
        config: config(budget),
        ...overrides,
    })

const fitting = (selection: ReturnType<typeof selectContext>) => {
    assert.ok(selection.fits, 'expected the context to fit')
    return selection
}

describe('selectContext', () => {
    it('sends only the current message when there is no history', () => {
        assert.deepEqual(select([], 100), {
            fits: true,
            messages: [CURRENT],
            estimatedInputTokens: 20,
            includedTurns: 0,
            excludedTurns: 0,
        })
    })

    it('includes the entire history when it fits', () => {
        const history = [...turn(1), ...turn(2)]
        assert.deepEqual(select(history, 100), {
            fits: true,
            messages: [...history, CURRENT],
            estimatedInputTokens: 60,
            includedTurns: 2,
            excludedTurns: 0,
        })
    })

    it('keeps the newest turns that fit, in chronological order', () => {
        const history = [...turn(1), ...turn(2), ...turn(3)]
        // 20 mandatory + 2 turns of 20 = 60; a third turn would need 80.
        assert.deepEqual(select(history, 70), {
            fits: true,
            messages: [...turn(2), ...turn(3), CURRENT],
            estimatedInputTokens: 60,
            includedTurns: 2,
            excludedTurns: 1,
        })
    })

    it('includes a turn that fills the budget exactly', () => {
        const selection = fitting(select([...turn(1), ...turn(2)], 60))
        assert.equal(selection.includedTurns, 2)
        assert.equal(selection.estimatedInputTokens, 60)
    })

    it('excludes a turn that is one token over the budget', () => {
        const selection = fitting(select([...turn(1), ...turn(2)], 59))
        assert.equal(selection.includedTurns, 1)
        assert.equal(selection.excludedTurns, 1)
        assert.equal(selection.estimatedInputTokens, 40)
    })

    it('sends mandatory context only when the newest turn is too large', () => {
        const history = [...turn(1), ...turn(2, 10, 500)]
        assert.deepEqual(select(history, 100), {
            fits: true,
            messages: [CURRENT],
            estimatedInputTokens: 20,
            includedTurns: 0,
            excludedTurns: 2,
        })
    })

    it('stops at an oversized middle turn instead of skipping it for older ones', () => {
        // Turn 1 would fit on its own, but including it would leave a gap.
        const history = [...turn(1), ...turn(2, 500, 10), ...turn(3)]
        const selection = fitting(select(history, 100))
        assert.deepEqual(selection.messages, [...turn(3), CURRENT])
        assert.equal(selection.includedTurns, 1)
        assert.equal(selection.excludedTurns, 2)
    })

    it('accepts mandatory context that exactly equals the budget', () => {
        const selection = fitting(select([...turn(1)], 20))
        assert.deepEqual(selection.messages, [CURRENT])
        assert.equal(selection.estimatedInputTokens, 20)
        assert.equal(selection.excludedTurns, 1)
    })

    it('rejects mandatory context that exceeds the budget by one token', () => {
        assert.deepEqual(select([...turn(1)], 19), { fits: false, estimatedMandatoryTokens: 20 })
    })

    it('rejects an oversized current message without truncating it', () => {
        assert.deepEqual(select([], 100, { userMessage: user('BIG', 200) }), {
            fits: false,
            estimatedMandatoryTokens: 210,
        })
    })

    it('counts the system prompt once, with its overhead, and not when absent', () => {
        const withOverhead = { ...config(100), messageOverheadTokens: 4 }
        const withSystem = fitting(select([], 100, { config: withOverhead }))
        assert.equal(withSystem.estimatedInputTokens, 10 + 4 + (10 + 4))
        // The system prompt is never added to the messages.
        assert.deepEqual(withSystem.messages, [CURRENT])

        const without = fitting(select([], 100, { config: withOverhead, systemPrompt: undefined }))
        assert.equal(without.estimatedInputTokens, 10 + 4)
    })

    describe('with a JSON output schema', () => {
        // {"type":"object"} = 17 characters = 17 tokens, so mandatory = 20 + 17 = 37.
        const outputFormat = { type: 'json', schema: { type: 'object' } } as const

        it('reserves the schema once, before selecting history', () => {
            // Both turns (40) fit without the schema, only the newest one with it.
            const history = [...turn(1), ...turn(2)]
            assert.equal(fitting(select(history, 60)).includedTurns, 2)

            const selection = fitting(select(history, 60, { outputFormat }))
            assert.deepEqual(selection.messages, [...turn(2), CURRENT])
            assert.equal(selection.estimatedInputTokens, 57)
            assert.equal(selection.excludedTurns, 1)
        })

        it('accepts an exact fit and rejects one token less', () => {
            assert.equal(fitting(select([], 37, { outputFormat })).estimatedInputTokens, 37)
            assert.deepEqual(select([], 36, { outputFormat }), {
                fits: false,
                estimatedMandatoryTokens: 37,
            })
        })

        it('reserves exactly the schema that is sent to the provider', async (t) => {
            const schema = z.object({ query: z.string().describe('What to look up') })
            const fetchMock = t.mock.method(globalThis, 'fetch', () =>
                Promise.resolve(
                    Response.json({
                        candidates: [
                            {
                                content: { parts: [{ text: '{"query":"x"}' }] },
                                finishReason: 'STOP',
                            },
                        ],
                    }),
                ),
            )
            const without = fitting(select([], 1000))
            const selection = fitting(
                select([], 1000, { outputFormat: toJsonOutputFormat(schema) }),
            )
            await generateStructured(
                createGeminiProvider({ apiKey: 'test-key', model: 'test-model' }),
                { messages: selection.messages },
                schema,
            )

            const [request] = fetchMock.mock.calls[0].arguments
            assert.ok(request instanceof Request)
            const sent = z
                .object({
                    generationConfig: z.object({
                        responseFormat: z.object({ text: z.object({ schema: z.unknown() }) }),
                    }),
                })
                .parse(await request.json())
            const sentSchema = JSON.stringify(sent.generationConfig.responseFormat.text.schema)
            // 1 character = 1 token here, so reserving it twice would double the difference.
            assert.equal(
                selection.estimatedInputTokens - without.estimatedInputTokens,
                sentSchema.length,
            )
        })

        it('changes nothing for explicit free-form text', () => {
            const history = [...turn(1), ...turn(2)]
            assert.deepEqual(
                select(history, 45, { outputFormat: { type: 'text' } }),
                select(history, 45),
            )
        })
    })

    describe('with tools', () => {
        // Sizes in characters = tokens (see config above).
        const tools = [{ name: 't', description: 'd', parameters: {} }]
        const TOOLS_TOKENS = JSON.stringify(tools).length
        const continuation = [
            {
                role: 'assistant' as const,
                parts: [
                    { type: 'tool_call' as const, toolCall: { id: '1', name: 't', arguments: {} } },
                ],
            },
            {
                role: 'tool' as const,
                results: [{ toolCallId: '1', name: 't', output: { result: 1 } }],
            },
        ]
        const CONTINUATION_TOKENS = continuation.reduce(
            (sum, message) => sum + JSON.stringify(message).length,
            0,
        )

        it('reserves the tool definitions once, before selecting history', () => {
            const selection = fitting(select([...turn(1)], 20 + TOOLS_TOKENS + 20, { tools }))
            assert.equal(selection.estimatedInputTokens, 40 + TOOLS_TOKENS)
            assert.equal(selection.includedTurns, 1)
            assert.equal(
                fitting(select([...turn(1)], 20 + TOOLS_TOKENS + 19, { tools })).includedTurns,
                0,
            )
        })

        it('appends the tool calls and results after the user message, as mandatory context', () => {
            const mandatory = 20 + TOOLS_TOKENS + CONTINUATION_TOKENS
            const selection = fitting(
                select([...turn(1), ...turn(2)], mandatory + 20, { tools, continuation }),
            )
            // Older turns make room; the calls and results stay together, last.
            assert.deepEqual(selection.messages, [...turn(2), CURRENT, ...continuation])
            assert.equal(selection.estimatedInputTokens, mandatory + 20)
            assert.equal(selection.excludedTurns, 1)
        })

        it('rejects when the mandatory context with tool results exceeds the budget', () => {
            const mandatory = 20 + TOOLS_TOKENS + CONTINUATION_TOKENS
            assert.deepEqual(select([], mandatory - 1, { tools, continuation }), {
                fits: false,
                estimatedMandatoryTokens: mandatory,
            })
        })
    })

    it('applies the safety margin to the budget', () => {
        // floor(100 * 0.5) = 50: mandatory 20 + one turn of 20 = 40; two would be 60.
        const selection = fitting(
            select([...turn(1), ...turn(2)], 100, {
                config: { ...config(100), safetyMargin: 0.5 },
            }),
        )
        assert.equal(selection.includedTurns, 1)
    })

    it('only ever selects complete turns, ending with the current message', () => {
        const history = [...turn(1, 3, 40), ...turn(2, 25, 4), ...turn(3, 7, 11), ...turn(4, 1, 30)]
        for (let budget = 20; budget <= 200; budget++) {
            const { messages } = fitting(select(history, budget))
            const selectedHistory = messages.slice(0, -1)
            assert.equal(messages.at(-1), CURRENT)
            assert.equal(selectedHistory.length % 2, 0)
            selectedHistory.forEach((message, i) => {
                assert.equal(message.role, i % 2 === 0 ? 'user' : 'assistant')
            })
            // Contiguous and newest: always a suffix of the stored history.
            assert.deepEqual(
                selectedHistory,
                history.slice(history.length - selectedHistory.length),
            )
        }
    })

    it('is deterministic', () => {
        const history = [...turn(1), ...turn(2), ...turn(3)]
        assert.deepEqual(select(history, 70), select(history, 70))
    })

    it('never mutates the stored history or the current message', () => {
        const history = Object.freeze(
            [...turn(1), ...turn(2), ...turn(3)].map((m) => Object.freeze(m)),
        )
        const snapshot = structuredClone(history)

        const selection = fitting(
            selectContext({
                history,
                systemPrompt: SYSTEM,
                userMessage: CURRENT,
                config: config(70),
            }),
        )

        assert.deepEqual(history, snapshot)
        assert.notEqual(selection.messages, history)
    })

    const malformed: [string, LlmMessage[]][] = [
        ['an incomplete turn', [...turn(1), user('U2')]],
        ['a history starting with an assistant message', [assistant('A0'), user('U1')]],
        ['two user messages in a row', [user('U1'), user('U2')]],
    ]
    for (const [name, history] of malformed) {
        it(`fails as an internal error for ${name}`, () => {
            assert.throws(() => select(history, 1000), /Stored history is malformed/)
        })
    }

    it('fails as an internal error when an estimate is unusable', () => {
        // 10 characters / 1e-300 is a finite number but not a safe integer.
        const broken = { ...config(100), charactersPerToken: 1e-300 }
        assert.throws(
            () => select([], 100, { config: broken }),
            /Token estimation returned an invalid result/,
        )
    })
})
