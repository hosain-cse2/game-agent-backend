import { z } from 'zod'
import type { GameReview } from '../data/reviews.js'
import { RATING_MAX, RATING_MIN, REVIEWS } from '../data/reviews.js'

// Independent of MCP: the schemas and the lookup work without the SDK, so the
// server only has to register them.

// Sent to the model with the tool, so it knows the data isn't real.
export const GET_GAME_REVIEWS_DESCRIPTION =
    'Get fictional sample ratings (0 to 10) and review summaries for one or more games by exact name. ' +
    'The reviews are sample data written for a demo, not real or verified reviews: ' +
    'say so when you use them, and never attribute them to critics, players or review sites. ' +
    'Games without a sample review are listed in notFound; no review is invented for them.'

export const MAX_GAME_NAMES = 10

export const getGameReviewsInputSchema = z.object({
    gameNames: z
        .array(
            // Trimmed before the length check, so whitespace-only names are rejected.
            z.string().trim().min(1).max(100),
        )
        .min(1)
        .max(MAX_GAME_NAMES)
        .describe(
            `Names of the games, 1 to ${MAX_GAME_NAMES}. Matched by exact name, ` +
                'case-insensitively; duplicates are returned once.',
        ),
})

const reviewSchema = z.object({
    gameName: z.string(),
    rating: z
        .number()
        .min(RATING_MIN)
        .max(RATING_MAX)
        .describe(`Fictional sample rating from ${RATING_MIN} to ${RATING_MAX}.`),
    pros: z.array(z.string()),
    cons: z.array(z.string()),
    summary: z.string(),
})

export const getGameReviewsOutputSchema = z.object({
    reviews: z.array(reviewSchema).describe('One review per found game, in request order.'),
    notFound: z
        .array(z.string())
        .describe('Requested names without a sample review, in request order.'),
})

export type GetGameReviewsInput = z.output<typeof getGameReviewsInputSchema>
export type GetGameReviewsOutput = z.output<typeof getGameReviewsOutputSchema>

const toKey = (name: string): string => name.toLowerCase()

// Expects validated input (names already trimmed). Names that differ only in
// case count as one request; the first spelling is kept for notFound. Unknown
// games are a valid result, not an error.
export const getGameReviews = (
    { gameNames }: GetGameReviewsInput,
    reviews: readonly GameReview[] = REVIEWS,
): GetGameReviewsOutput => {
    const reviewsByKey = new Map(reviews.map((review) => [toKey(review.gameName), review]))
    const uniqueNames = gameNames.filter(
        (name, index) => gameNames.findIndex((other) => toKey(other) === toKey(name)) === index,
    )
    const output: GetGameReviewsOutput = { reviews: [], notFound: [] }
    for (const name of uniqueNames) {
        const review = reviewsByKey.get(toKey(name))
        if (review === undefined) {
            output.notFound.push(name)
        } else {
            output.reviews.push({ ...review, pros: [...review.pros], cons: [...review.cons] })
        }
    }
    return output
}
