import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ContextConfig } from './context.config'
import {
    DEFAULT_CONTEXT_CONFIG,
    calculateEffectiveInputBudget,
    parseContextConfig,
} from './context.config'

const withValue = (overrides: Partial<Record<keyof ContextConfig, unknown>>): unknown => ({
    ...DEFAULT_CONTEXT_CONFIG,
    ...overrides,
})

describe('context configuration', () => {
    it('uses the agreed experimental defaults', () => {
        assert.deepEqual(DEFAULT_CONTEXT_CONFIG, {
            inputTokenBudget: 8192,
            charactersPerToken: 3,
            messageOverheadTokens: 4,
            safetyMargin: 0.1,
        })
    })

    it('derives the effective budget by flooring budget * (1 - margin)', () => {
        assert.equal(calculateEffectiveInputBudget(DEFAULT_CONTEXT_CONFIG), 7372)
        assert.equal(
            calculateEffectiveInputBudget({ ...DEFAULT_CONTEXT_CONFIG, safetyMargin: 0 }),
            8192,
        )
        assert.equal(
            calculateEffectiveInputBudget({ ...DEFAULT_CONTEXT_CONFIG, inputTokenBudget: 15 }),
            13, // floor(13.5)
        )
    })

    it('accepts the defaults and returns a frozen copy', () => {
        const config = parseContextConfig(DEFAULT_CONTEXT_CONFIG)
        assert.deepEqual(config, DEFAULT_CONTEXT_CONFIG)
        assert.ok(Object.isFrozen(config))
    })

    it('accepts boundary values: zero overhead, zero margin, fractional ratio', () => {
        assert.doesNotThrow(() =>
            parseContextConfig({
                inputTokenBudget: 1,
                charactersPerToken: 0.5,
                messageOverheadTokens: 0,
                safetyMargin: 0,
            }),
        )
    })

    const invalid: [string, unknown][] = [
        ['a non-object', 'big'],
        ['a missing setting', { inputTokenBudget: 8192 }],
        ['a zero budget', withValue({ inputTokenBudget: 0 })],
        ['a negative budget', withValue({ inputTokenBudget: -1 })],
        ['a fractional budget', withValue({ inputTokenBudget: 8192.5 })],
        ['an unsafe integer budget', withValue({ inputTokenBudget: Number.MAX_SAFE_INTEGER + 1 })],
        ['an infinite budget', withValue({ inputTokenBudget: Infinity })],
        ['a string budget', withValue({ inputTokenBudget: '8192' })],
        ['a zero ratio', withValue({ charactersPerToken: 0 })],
        ['a negative ratio', withValue({ charactersPerToken: -3 })],
        ['a NaN ratio', withValue({ charactersPerToken: NaN })],
        ['an infinite ratio', withValue({ charactersPerToken: Infinity })],
        ['a negative overhead', withValue({ messageOverheadTokens: -1 })],
        ['a fractional overhead', withValue({ messageOverheadTokens: 0.5 })],
        ['a negative margin', withValue({ safetyMargin: -0.1 })],
        ['a margin of 1', withValue({ safetyMargin: 1 })],
        ['a NaN margin', withValue({ safetyMargin: NaN })],
        [
            'a margin leaving no effective budget',
            withValue({ inputTokenBudget: 1, safetyMargin: 0.5 }),
        ],
    ]
    for (const [name, input] of invalid) {
        it(`rejects ${name}`, () => {
            assert.throws(() => parseContextConfig(input), /^Error: Invalid context configuration/)
        })
    }
})
