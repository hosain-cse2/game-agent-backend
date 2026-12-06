import { randomUUID } from 'node:crypto'
import type { LlmMessage } from '../../integrations/llm/llm.types'

// A conversation is its server-generated ID and its ordered messages (oldest first).
export type Conversation = {
    readonly id: string
    readonly messages: readonly LlmMessage[]
}

export type ConversationStore = {
    // Saves a new conversation under a new unique ID.
    create: (messages: readonly LlmMessage[]) => Conversation
    get: (id: string) => Conversation | undefined
    // Replaces the messages of an existing conversation.
    update: (id: string, messages: readonly LlmMessage[]) => Conversation
}

// Stores frozen copies: neither callers nor later changes to the arrays they
// passed in can alter stored history.
const freezeMessages = (messages: readonly LlmMessage[]): readonly LlmMessage[] =>
    Object.freeze(messages.map(({ role, content }) => Object.freeze({ role, content })))

// In memory only: everything is lost when the process restarts, and each
// process has its own conversations. Create one store per app (index.ts).
export const createConversationStore = (): ConversationStore => {
    const conversations = new Map<string, Conversation>()

    const save = (id: string, messages: readonly LlmMessage[]): Conversation => {
        const conversation = Object.freeze({ id, messages: freezeMessages(messages) })
        conversations.set(id, conversation)
        return conversation
    }

    return {
        create: (messages) => save(randomUUID(), messages),
        get: (id) => conversations.get(id),
        update: (id, messages) => {
            if (!conversations.has(id)) {
                // A bug in the caller, not a client error: callers check get() first.
                throw new Error('Cannot update a conversation that does not exist')
            }
            return save(id, messages)
        },
    }
}
