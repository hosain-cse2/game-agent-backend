import { describe, expect, it } from 'vitest'
import type { GameReview } from '../data/reviews.js'
import { REVIEWS } from '../data/reviews.js'
import {
    getGameReviews,
    getGameReviewsInputSchema,
    getGameReviewsOutputSchema,
    MAX_GAME_NAMES,
} from './get-game-reviews.js'

// Looks up as the MCP server does: validate (and trim) the input first.
const lookUp = (input: unknown) => getGameReviews(getGameReviewsInputSchema.parse(input))
const foundNames = (gameNames: string[]) =>
    lookUp({ gameNames }).reviews.map((review) => review.gameName)

describe('getGameReviews', () => {
    it('returns the sample review of a game', () => {
        expect(lookUp({ gameNames: ["Baldur's Gate 3"] })).toEqual({
            reviews: [
                {
                    gameName: "Baldur's Gate 3",
                    rating: 9.5,
                    pros: ['Storytelling', 'Character customization', 'Meaningful choices'],
                    cons: ['Complex combat mechanics', 'Long playtime'],
                    summary: 'A story-driven RPG with extensive player choices.',
                },
            ],
            notFound: [],
        })
    })

    it('returns several games in request order', () => {
        expect(foundNames(['Portal 2', "Baldur's Gate 3", 'Hades'])).toEqual([
            'Portal 2',
            "Baldur's Gate 3",
            'Hades',
        ])
    })

    it('matches names case-insensitively and returns the catalogue spelling', () => {
        for (const name of ['the witcher 3', 'THE WITCHER 3', 'The Witcher 3']) {
            expect(foundNames([name])).toEqual(['The Witcher 3'])
        }
    })

    it('ignores whitespace around names', () => {
        expect(foundNames(['  Celeste\t'])).toEqual(['Celeste'])
    })

    it('returns a game once when it is requested more than once, also in other cases', () => {
        expect(lookUp({ gameNames: ['Hades', 'hades', 'HADES', 'Hades'] })).toEqual({
            reviews: [expect.objectContaining({ gameName: 'Hades' })],
            notFound: [],
        })
        expect(lookUp({ gameNames: ['Unknown Game', 'unknown game'] }).notFound).toEqual([
            'Unknown Game',
        ])
    })

    it('lists unknown games in notFound without inventing a review', () => {
        expect(lookUp({ gameNames: ['Not A Real Game'] })).toEqual({
            reviews: [],
            notFound: ['Not A Real Game'],
        })
    })

    it('returns the found games and lists the rest when only some exist', () => {
        expect(lookUp({ gameNames: ['Hades', 'Unknown Game', 'Portal 2', 'Another One'] })).toEqual(
            {
                reviews: [
                    expect.objectContaining({ gameName: 'Hades' }),
                    expect.objectContaining({ gameName: 'Portal 2' }),
                ],
                notFound: ['Unknown Game', 'Another One'],
            },
        )
    })

    it('matches whole names only, not parts of them', () => {
        expect(lookUp({ gameNames: ['Hollow', 'Witcher 3', 'Hollow Knight: Silksong'] })).toEqual({
            reviews: [],
            notFound: ['Hollow', 'Witcher 3', 'Hollow Knight: Silksong'],
        })
    })

    it('returns copies, so changing a result never changes the sample data', () => {
        const [review] = lookUp({ gameNames: ['Hades'] }).reviews
        review.pros.push('Changed')
        expect(REVIEWS.find((sample) => sample.gameName === 'Hades')?.pros).not.toContain('Changed')
    })

    it('uses the given reviews, and every result matches the output schema', () => {
        const reviews: GameReview[] = [
            { gameName: 'A', rating: 1, pros: ['p'], cons: ['c'], summary: 's' },
        ]
        const output = getGameReviews({ gameNames: ['a', 'B'] }, reviews)
        expect(output).toEqual({ reviews: [reviews[0]], notFound: ['B'] })
        expect(getGameReviewsOutputSchema.safeParse(output).success).toBe(true)
    })

    it(`accepts 1 to ${MAX_GAME_NAMES} names`, () => {
        const names = (count: number) => Array.from({ length: count }, (_, index) => `G${index}`)
        expect(getGameReviewsInputSchema.safeParse({ gameNames: names(1) }).success).toBe(true)
        expect(
            getGameReviewsInputSchema.safeParse({ gameNames: names(MAX_GAME_NAMES) }).success,
        ).toBe(true)
        for (const gameNames of [[], names(MAX_GAME_NAMES + 1)]) {
            expect(getGameReviewsInputSchema.safeParse({ gameNames }).success).toBe(false)
        }
    })

    it('rejects empty, whitespace-only, too long and non-string names', () => {
        for (const name of ['', '   ', 'x'.repeat(101), 42, null]) {
            expect(getGameReviewsInputSchema.safeParse({ gameNames: [name] }).success).toBe(false)
        }
    })

    it('rejects missing names and a single string instead of a list', () => {
        for (const input of [{}, { gameNames: 'Hades' }]) {
            expect(getGameReviewsInputSchema.safeParse(input).success).toBe(false)
        }
    })
})
