import { McpServer } from '@modelcontextprotocol/server'
import {
    SEARCH_GAMES_DESCRIPTION,
    searchGames,
    searchGamesInputSchema,
    searchGamesOutputSchema,
} from './tools/search-games.js'

export const SERVER_INFO = { name: 'game-mcp-server', version: '1.0.0' }

// Separate from the entry point, so tests can connect a client to it in memory.
// Each call creates a new server; a new tool is one more registerTool() call here.
export const createServer = (): McpServer => {
    const server = new McpServer(SERVER_INFO)

    // The SDK validates the arguments against the input schema and the result
    // against the output schema.
    server.registerTool(
        'searchGames',
        {
            description: SEARCH_GAMES_DESCRIPTION,
            inputSchema: searchGamesInputSchema,
            outputSchema: searchGamesOutputSchema,
        },
        (input) => {
            const output = searchGames(input)
            return {
                // The same result as text, for clients that don't read structuredContent.
                content: [{ type: 'text', text: JSON.stringify(output) }],
                structuredContent: output,
            }
        },
    )

    return server
}
