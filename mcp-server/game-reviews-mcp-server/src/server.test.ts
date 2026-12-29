import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer, SERVER_INFO } from './server.js'
import { GET_GAME_REVIEWS_DESCRIPTION, MAX_GAME_NAMES } from './tools/get-game-reviews.js'

// A real MCP client and server from the official SDK, connected in memory:
// the same protocol messages as over stdio, without starting a process.
const connect = async () => {
    const server = createServer()
    const client = new Client({ name: 'test-client', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    return { server, client }
}

const textOf = (result: { content: unknown }): string => {
    const [first] = result.content as { type: string; text: string }[]
    expect(first.type).toBe('text')
    return first.text
}

describe('game-reviews-mcp-server', () => {
    let connection: Awaited<ReturnType<typeof connect>>

    beforeEach(async () => {
        connection = await connect()
    })

    afterEach(async () => {
        await connection.client.close()
        await connection.server.close()
    })

    const callGetGameReviews = (args: Record<string, unknown>) =>
        connection.client.callTool({ name: 'getGameReviews', arguments: args })

    it('initializes and reports its identity and tool capability', () => {
        const { client } = connection
        expect(client.getServerVersion()).toEqual(SERVER_INFO)
        expect(client.getServerCapabilities()?.tools).toBeDefined()
    })

    it('lists getGameReviews with its description and schemas, without a context argument', async () => {
        const { tools } = await connection.client.listTools()

        expect(tools.map((tool) => tool.name)).toEqual(['getGameReviews'])
        const [tool] = tools
        expect(tool.description).toBe(GET_GAME_REVIEWS_DESCRIPTION)
        expect(tool.inputSchema).toMatchObject({
            type: 'object',
            properties: {
                gameNames: {
                    type: 'array',
                    items: { type: 'string', minLength: 1, maxLength: 100 },
                    minItems: 1,
                    maxItems: MAX_GAME_NAMES,
                },
            },
            required: ['gameNames'],
        })
        expect(Object.keys(tool.inputSchema.properties ?? {})).toEqual(['gameNames'])
        expect(tool.outputSchema).toMatchObject({
            type: 'object',
            properties: {
                reviews: { type: 'array' },
                notFound: { type: 'array', items: { type: 'string' } },
            },
            required: ['reviews', 'notFound'],
        })
    })

    it('returns structured reviews for several games, with the same text', async () => {
        const result = await callGetGameReviews({ gameNames: ['portal 2', 'Hades'] })

        expect(result.isError).toBeFalsy()
        expect(result.structuredContent).toEqual({
            reviews: [
                {
                    gameName: 'Portal 2',
                    rating: 9.6,
                    pros: ['Clever puzzles', 'Humor', 'Co-op mode'],
                    cons: ['Short campaign'],
                    summary: 'A physics puzzle game with sharp writing and a co-op campaign.',
                },
                {
                    gameName: 'Hades',
                    rating: 9.4,
                    pros: ['Fast combat', 'Story that progresses between runs'],
                    cons: ['Repetitive for some players'],
                    summary: 'An action roguelike where every escape attempt advances the story.',
                },
            ],
            notFound: [],
        })
        expect(JSON.parse(textOf(result))).toEqual(result.structuredContent)
    })

    it('returns found games and notFound together when only some exist', async () => {
        const result = await callGetGameReviews({
            gameNames: ["Baldur's Gate 3", 'Unknown Game', "baldur's gate 3"],
        })

        expect(result.isError).toBeFalsy()
        expect(result.structuredContent).toMatchObject({
            reviews: [{ gameName: "Baldur's Gate 3" }],
            notFound: ['Unknown Game'],
        })
    })

    it('treats only unknown games as a successful result', async () => {
        const result = await callGetGameReviews({ gameNames: ['Unknown Game'] })

        expect(result.isError).toBeFalsy()
        expect(result.structuredContent).toEqual({ reviews: [], notFound: ['Unknown Game'] })
        expect(JSON.parse(textOf(result))).toEqual(result.structuredContent)
    })

    const invalidCalls: [string, Record<string, unknown>][] = [
        ['missing game names', {}],
        ['an empty list', { gameNames: [] }],
        ['too many names', { gameNames: Array.from({ length: 11 }, (_, index) => `G${index}`) }],
        ['a whitespace-only name', { gameNames: ['   '] }],
        ['a name that is not a string', { gameNames: [42] }],
        ['a single string instead of a list', { gameNames: 'Hades' }],
    ]
    for (const [name, args] of invalidCalls) {
        it(`returns a tool error for ${name}`, async () => {
            const result = await callGetGameReviews(args)

            expect(result.isError).toBe(true)
            expect(result.structuredContent).toBeUndefined()
            const text = textOf(result)
            expect(text).toMatch(/Input validation error/)
            expect(text).toMatch(/gameNames/)
        })
    }

    it('closes the connection on both sides', async () => {
        const { client, server } = connection
        const closed: string[] = []
        client.onclose = () => closed.push('client')
        server.server.onclose = () => closed.push('server')

        await client.close()

        expect(closed.sort()).toEqual(['client', 'server'])
    })
})
