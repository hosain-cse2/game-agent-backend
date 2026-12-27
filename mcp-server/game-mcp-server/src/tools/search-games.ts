import { z } from 'zod'
import type { Game } from '../data/games.js'
import { GAMES, GENRES } from '../data/games.js'

// Independent of MCP: the schemas and the search work without the SDK, so the
// server only has to register them.

export const SEARCH_GAMES_DESCRIPTION =
    'Search a sample game catalogue by genre and return matching games with sample prices.'

export const searchGamesInputSchema = z.object({
    // Trimmed before the length check, so whitespace-only input is rejected.
    // Matching is exact, so the model is told which genres exist.
    genre: z
        .string()
        .trim()
        .min(1)
        .describe(`Genre to search for. Case-insensitive. One of: ${GENRES.join(', ')}.`),
    limit: z.int().min(1).max(10).describe('Maximum number of games to return, from 1 to 10.'),
})

const gameSchema = z.object({
    id: z.string(),
    name: z.string(),
    genre: z.string(),
    price: z.number().describe('Sample price, not a verified or live market price.'),
    currency: z.literal('EUR'),
})

export const searchGamesOutputSchema = z.object({
    games: z.array(gameSchema).describe('Matching games in catalogue order; empty if none match.'),
})

export type SearchGamesInput = z.output<typeof searchGamesInputSchema>
export type SearchGamesOutput = z.output<typeof searchGamesOutputSchema>

// Expects validated input (genre already trimmed). No match is a valid,
// empty result, not an error.
export const searchGames = (
    { genre, limit }: SearchGamesInput,
    catalogue: readonly Game[] = GAMES,
): SearchGamesOutput => {
    const wanted = genre.toLowerCase()
    return {
        games: catalogue.filter((game) => game.genre.toLowerCase() === wanted).slice(0, limit),
    }
}
