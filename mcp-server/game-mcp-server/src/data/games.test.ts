import { describe, expect, it } from 'vitest'
import { searchGamesInputSchema } from '../tools/search-games.js'
import { GAMES, GENRES, toGameId } from './games.js'

describe('the game catalogue', () => {
    it('has 300 games, 15 in each of its 20 genres', () => {
        expect(GAMES).toHaveLength(300)
        expect(GENRES).toHaveLength(20)
        for (const genre of GENRES) {
            expect(GAMES.filter((game) => game.genre === genre)).toHaveLength(15)
        }
    })

    it('has unique ids and names, and no two genres differing only in case', () => {
        expect(new Set(GAMES.map((game) => game.id)).size).toBe(GAMES.length)
        expect(new Set(GAMES.map((game) => game.name)).size).toBe(GAMES.length)
        // Search is case-insensitive, so such genres would be merged.
        expect(new Set(GENRES.map((genre) => genre.toLowerCase())).size).toBe(GENRES.length)
    })

    it('has positive EUR prices with at most two decimals', () => {
        for (const game of GAMES) {
            expect(game.price).toBeGreaterThan(0)
            expect(Math.round(game.price * 100) / 100).toBe(game.price)
            expect(game.currency).toBe('EUR')
        }
    })

    it('derives readable ids from the names', () => {
        expect(toGameId("Baldur's Gate 3")).toBe('baldurs-gate-3')
        expect(toGameId('Guilty Gear -Strive-')).toBe('guilty-gear-strive')
        expect(toGameId('Steins;Gate')).toBe('steins-gate')
        for (const game of GAMES) {
            expect(game.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
        }
    })

    it('keeps the original sample games and their ids', () => {
        const original = [
            ['baldurs-gate-3', 'RPG', 59.99],
            ['the-witcher-3', 'RPG', 29.99],
            ['skyrim', 'RPG', 39.99],
            ['hades', 'Roguelike', 24.99],
            ['civilization-vi', 'Strategy', 29.99],
            ['portal-2', 'Puzzle', 9.99],
        ] as const
        for (const [id, genre, price] of original) {
            expect(GAMES.find((game) => game.id === id)).toMatchObject({ genre, price })
        }
    })

    it('tells the model every genre in the tool description', () => {
        const description = searchGamesInputSchema.shape.genre.description ?? ''
        for (const genre of GENRES) {
            expect(description).toContain(genre)
        }
    })
})
