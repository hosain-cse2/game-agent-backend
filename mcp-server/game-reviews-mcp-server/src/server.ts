import { McpServer } from '@modelcontextprotocol/server'
import {
    GET_GAME_REVIEWS_DESCRIPTION,
    getGameReviews,
    getGameReviewsInputSchema,
    getGameReviewsOutputSchema,
} from './tools/get-game-reviews.js'

export const SERVER_INFO = { name: 'game-reviews-mcp-server', version: '1.0.0' }

// Separate from the entry point, so tests can connect a client to it in memory.
// Each call creates a new server.
export const createServer = (): McpServer => {
    const server = new McpServer(SERVER_INFO)

    // The SDK validates the arguments against the input schema and the result
    // against the output schema.
    server.registerTool(
        'getGameReviews',
        {
            description: GET_GAME_REVIEWS_DESCRIPTION,
            inputSchema: getGameReviewsInputSchema,
            outputSchema: getGameReviewsOutputSchema,
        },
        (input) => {
            const output = getGameReviews(input)
            return {
                // The same result as text, for clients that don't read structuredContent.
                content: [{ type: 'text', text: JSON.stringify(output) }],
                structuredContent: output,
            }
        },
    )

    return server
}
