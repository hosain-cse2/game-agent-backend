import { randomUUID } from 'node:crypto'
import type { ChatMessage } from './chat.types'

// Temporary: echoes the message to prove the round trip works.
// The Claude API call replaces this in a later stage.
export const createReply = (message: string): ChatMessage => ({
    id: randomUUID(),
    role: 'assistant',
    content: `Temporary response. You said: ${message}`,
    createdAt: new Date().toISOString(),
})
