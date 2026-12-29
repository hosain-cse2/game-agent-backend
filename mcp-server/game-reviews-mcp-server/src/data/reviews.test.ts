import { describe, expect, it } from 'vitest'
import { getGameReviewsOutputSchema } from '../tools/get-game-reviews.js'
import { RATING_MAX, RATING_MIN, REVIEWS } from './reviews.js'

describe('the sample reviews', () => {
    it('has 24 reviews with unique names, also ignoring case', () => {
        expect(REVIEWS).toHaveLength(24)
        // Lookup is case-insensitive, so names differing only in case would clash.
        expect(new Set(REVIEWS.map((review) => review.gameName.toLowerCase())).size).toBe(
            REVIEWS.length,
        )
    })

    it('has names without surrounding whitespace, as requests are trimmed', () => {
        for (const { gameName } of REVIEWS) {
            expect(gameName).toBe(gameName.trim())
            expect(gameName).not.toBe('')
        }
    })

    it('has ratings from 0 to 10 with at most one decimal', () => {
        for (const { rating } of REVIEWS) {
            expect(rating).toBeGreaterThanOrEqual(RATING_MIN)
            expect(rating).toBeLessThanOrEqual(RATING_MAX)
            expect(Math.round(rating * 10) / 10).toBe(rating)
        }
    })

    it('has at least one pro and one con and a summary for every game', () => {
        for (const { pros, cons, summary } of REVIEWS) {
            expect(pros.length).toBeGreaterThan(0)
            expect(cons.length).toBeGreaterThan(0)
            expect(summary.trim()).not.toBe('')
        }
    })

    it('matches the output schema', () => {
        const output = { reviews: REVIEWS, notFound: [] }
        expect(getGameReviewsOutputSchema.safeParse(output).success).toBe(true)
    })
})
