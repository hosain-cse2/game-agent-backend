import { describe, expect, it } from 'vitest'
import type { Game } from '../data/games.js'
import { searchGames, searchGamesInputSchema } from './search-games.js'

// Searches as the MCP server does: validate (and trim) the input first.
const search = (input: unknown) => searchGames(searchGamesInputSchema.parse(input))
const names = (input: unknown) => search(input).games.map((game) => game.name)

describe('searchGames', () => {
    it('returns the matching games with their sample prices', () => {
        expect(search({ genre: 'Strategy', limit: 10 })).toEqual({
            games: [
                {
                    id: 'civilization-vi',
                    name: 'Civilization VI',
                    genre: 'Strategy',
                    price: 29.99,
                    currency: 'EUR',
                },
            ],
        })
    })

    it('matches the genre case-insensitively', () => {
        const expected = ["Baldur's Gate 3", 'The Witcher 3', 'Skyrim']
        for (const genre of ['RPG', 'rpg', 'Rpg']) {
            expect(names({ genre, limit: 10 })).toEqual(expected)
        }
    })

    it('ignores whitespace around the genre', () => {
        expect(names({ genre: '  puzzle\t', limit: 10 })).toEqual(['Portal 2'])
    })

    it('rejects an empty or whitespace-only genre', () => {
        for (const genre of ['', '   ']) {
            expect(searchGamesInputSchema.safeParse({ genre, limit: 1 }).success).toBe(false)
        }
    })

    it('returns at most the requested number of games', () => {
        expect(names({ genre: 'RPG', limit: 2 })).toEqual(["Baldur's Gate 3", 'The Witcher 3'])
        expect(names({ genre: 'RPG', limit: 1 })).toEqual(["Baldur's Gate 3"])
    })

    it('returns an empty list for an unknown genre', () => {
        expect(search({ genre: 'Racing', limit: 5 })).toEqual({ games: [] })
    })

    it('keeps catalogue order, and gives the same result every time', () => {
        const catalogue: Game[] = [
            { id: 'b', name: 'B', genre: 'RPG', price: 1, currency: 'EUR' },
            { id: 'x', name: 'X', genre: 'Puzzle', price: 2, currency: 'EUR' },
            { id: 'a', name: 'A', genre: 'rpg', price: 3, currency: 'EUR' },
        ]
        const first = searchGames({ genre: 'rpg', limit: 10 }, catalogue)
        expect(first.games.map((game) => game.id)).toEqual(['b', 'a'])
        expect(searchGames({ genre: 'rpg', limit: 10 }, catalogue)).toEqual(first)
    })

    it('rejects limits outside 1 to 10 and non-integer limits', () => {
        for (const limit of [0, 11, 1.5, '3']) {
            expect(searchGamesInputSchema.safeParse({ genre: 'RPG', limit }).success).toBe(false)
        }
    })
})
