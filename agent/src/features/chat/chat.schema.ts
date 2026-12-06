import { z } from 'zod'

export const MAX_MESSAGE_LENGTH = 4000

// Runtime check for POST /api/chat. trim() runs before min(1), so a
// whitespace-only message counts as empty.
export const chatRequestSchema = z.object(
    {
        message: z
            .string({
                error: (issue) =>
                    issue.input === undefined ? 'message is required' : 'message must be a string',
            })
            .trim()
            .min(1, 'message must not be empty')
            .max(MAX_MESSAGE_LENGTH, `message must be at most ${MAX_MESSAGE_LENGTH} characters`),
        // Omitted for the first message; then the ID the server returned.
        conversationId: z.uuid({ error: 'conversationId must be a UUID' }).optional(),
    },
    { error: 'Request body must be a JSON object' },
)
