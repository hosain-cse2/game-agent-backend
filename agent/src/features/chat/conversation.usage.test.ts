import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { addTurnUsage, combineUsage, EMPTY_CONVERSATION_USAGE } from './conversation.usage'

describe('addTurnUsage', () => {
    it('starts from zero tokens and zero turns', () => {
        assert.deepEqual(EMPTY_CONVERSATION_USAGE, {
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            reportedTurns: 0,
            unreportedTurns: 0,
        })
    })

    it('adds input, output and total independently, keeping the reported total', () => {
        const first = addTurnUsage(EMPTY_CONVERSATION_USAGE, {
            inputTokens: 12,
            outputTokens: 4,
            totalTokens: 30, // includes 14 thinking tokens
        })
        const second = addTurnUsage(first, { inputTokens: 40, outputTokens: 6, totalTokens: 46 })

        assert.deepEqual(second, {
            inputTokens: 52,
            outputTokens: 10,
            totalTokens: 76,
            reportedTurns: 2,
            unreportedTurns: 0,
        })
    })

    it('counts unknown usage as an unreported turn, never as zero tokens', () => {
        const reported = addTurnUsage(EMPTY_CONVERSATION_USAGE, {
            inputTokens: 5,
            outputTokens: 2,
            totalTokens: 7,
        })
        const withUnknown = addTurnUsage(reported, undefined)

        assert.deepEqual(withUnknown, {
            inputTokens: 5,
            outputTokens: 2,
            totalTokens: 7,
            reportedTurns: 1,
            unreportedTurns: 1,
        })
    })

    it('returns a new frozen object and leaves its input unchanged', () => {
        const before = EMPTY_CONVERSATION_USAGE
        const after = addTurnUsage(before, { inputTokens: 1, outputTokens: 1, totalTokens: 2 })

        assert.notEqual(after, before)
        assert.equal(before.totalTokens, 0)
        assert.ok(Object.isFrozen(after))
        assert.ok(Object.isFrozen(EMPTY_CONVERSATION_USAGE))
    })
})

describe('combineUsage', () => {
    it('adds the usage of every inference in one interaction', () => {
        assert.deepEqual(
            combineUsage([
                { inputTokens: 10, outputTokens: 2, totalTokens: 15 },
                { inputTokens: 20, outputTokens: 3, totalTokens: 25 },
            ]),
            { inputTokens: 30, outputTokens: 5, totalTokens: 40 },
        )
    })

    it('is unknown, not partial, if any inference reported no usage', () => {
        assert.equal(
            combineUsage([{ inputTokens: 10, outputTokens: 2, totalTokens: 15 }, undefined]),
            undefined,
        )
    })
})
