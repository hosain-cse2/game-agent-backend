import type { z } from 'zod'
import type { chatRequestSchema } from './chat.schema'

// Derived from the schema, so the type and the runtime check can't drift apart.
export type ChatRequest = z.infer<typeof chatRequestSchema>

export type ChatMessage = {
    id: string
    role: 'assistant'
    content: string
    // ISO 8601, e.g. 2026-11-30T10:00:00.000Z
    createdAt: string
}

export type ChatResponse = {
    // Send this back with the next message to continue the conversation.
    conversationId: string
    message: ChatMessage
}
