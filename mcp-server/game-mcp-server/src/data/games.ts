// Sample data for learning purposes. The prices are made up: they are not
// verified or live market prices.
export type Game = {
    readonly id: string
    readonly name: string
    readonly genre: string
    readonly price: number
    readonly currency: 'EUR'
}

// The order is fixed, so search results are deterministic.
export const GAMES: readonly Game[] = Object.freeze([
    { id: 'baldurs-gate-3', name: "Baldur's Gate 3", genre: 'RPG', price: 59.99, currency: 'EUR' },
    { id: 'the-witcher-3', name: 'The Witcher 3', genre: 'RPG', price: 29.99, currency: 'EUR' },
    { id: 'skyrim', name: 'Skyrim', genre: 'RPG', price: 39.99, currency: 'EUR' },
    { id: 'hades', name: 'Hades', genre: 'Roguelike', price: 24.99, currency: 'EUR' },
    {
        id: 'civilization-vi',
        name: 'Civilization VI',
        genre: 'Strategy',
        price: 29.99,
        currency: 'EUR',
    },
    { id: 'portal-2', name: 'Portal 2', genre: 'Puzzle', price: 9.99, currency: 'EUR' },
])
