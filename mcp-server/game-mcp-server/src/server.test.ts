import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer, SERVER_INFO } from './server.js'
import { SEARCH_GAMES_DESCRIPTION } from './tools/search-games.js'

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

describe('game-mcp-server', () => {
    let connection: Awaited<ReturnType<typeof connect>>

    beforeEach(async () => {
        connection = await connect()
    })

    afterEach(async () => {
        await connection.client.close()
        await connection.server.close()
    })

    it('initializes and reports its identity and tool capability', () => {
        const { client } = connection
        expect(client.getServerVersion()).toEqual(SERVER_INFO)
        expect(client.getServerCapabilities()?.tools).toBeDefined()
    })

    it('lists searchGames with its description and schemas', async () => {
        const { tools } = await connection.client.listTools()

        expect(tools.map((tool) => tool.name)).toEqual(['searchGames'])
        const [tool] = tools
        expect(tool.description).toBe(SEARCH_GAMES_DESCRIPTION)
        expect(tool.inputSchema).toMatchObject({
            type: 'object',
            properties: {
                genre: { type: 'string', minLength: 1 },
                limit: { type: 'integer', minimum: 1, maximum: 10 },
            },
            required: ['genre', 'limit'],
        })
        expect(tool.outputSchema).toMatchObject({
            type: 'object',
            properties: { games: { type: 'array' } },
            required: ['games'],
        })
    })

    it('runs searchGames and returns structured output with the same text', async () => {
        const result = await connection.client.callTool({
            name: 'searchGames',
            arguments: { genre: ' rpg ', limit: 2 },
        })

        expect(result.isError).toBeFalsy()
        expect(result.structuredContent).toEqual({
            games: [
                {
                    id: 'baldurs-gate-3',
                    name: "Baldur's Gate 3",
                    genre: 'RPG',
                    price: 59.99,
                    currency: 'EUR',
                },
                {
                    id: 'the-witcher-3',
                    name: 'The Witcher 3',
                    genre: 'RPG',
                    price: 29.99,
                    currency: 'EUR',
                },
            ],
        })
        expect(JSON.parse(textOf(result))).toEqual(result.structuredContent)
    })

    it('treats no matches as a successful, empty result', async () => {
        const result = await connection.client.callTool({
            name: 'searchGames',
            arguments: { genre: 'Knitting', limit: 3 },
        })

        expect(result.isError).toBeFalsy()
        expect(result.structuredContent).toEqual({ games: [] })
        expect(JSON.parse(textOf(result))).toEqual({ games: [] })
    })

    const invalidCalls: [string, Record<string, unknown>, RegExp][] = [
        ['an empty genre', { genre: '   ', limit: 3 }, /genre/],
        ['a genre that is not a string', { genre: 42, limit: 3 }, /genre/],
        ['a missing genre', { limit: 3 }, /genre/],
        ['a missing limit', { genre: 'RPG' }, /limit/],
        ['a limit of 0', { genre: 'RPG', limit: 0 }, /limit/],
        ['a limit of 11', { genre: 'RPG', limit: 11 }, /limit/],
        ['a fractional limit', { genre: 'RPG', limit: 2.5 }, /limit/],
    ]
    for (const [name, args, field] of invalidCalls) {
        it(`returns a tool error for ${name}`, async () => {
            const result = await connection.client.callTool({
                name: 'searchGames',
                arguments: args,
            })

            expect(result.isError).toBe(true)
            expect(result.structuredContent).toBeUndefined()
            const text = textOf(result)
            expect(text).toMatch(/Input validation error/)
            expect(text).toMatch(field)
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
