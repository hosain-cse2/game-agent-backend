import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { LlmMessage } from '../../integrations/llm/llm.types'
import { createConversationStore } from './conversation.store'
import type { ConversationUsage } from './conversation.usage'
import { EMPTY_CONVERSATION_USAGE } from './conversation.usage'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const TURN: LlmMessage[] = [
    { role: 'user', content: 'Recommend an RPG' },
    { role: 'assistant', content: 'Try Hades.' },
]

const USAGE: ConversationUsage = {
    inputTokens: 12,
    outputTokens: 4,
    totalTokens: 30,
    reportedTurns: 1,
    unreportedTurns: 0,
}

describe('createConversationStore', () => {
    it('creates a conversation with a new UUID and returns it from get()', () => {
        const store = createConversationStore()
        const conversation = store.create(TURN, USAGE)

        assert.match(conversation.id, UUID_PATTERN)
        assert.deepEqual(conversation.messages, TURN)
        assert.deepEqual(conversation.usage, USAGE)
        assert.equal(store.get(conversation.id), conversation)
    })

    it('gives every conversation a unique ID', () => {
        const store = createConversationStore()
        const ids = new Set(Array.from({ length: 100 }, () => store.create(TURN, USAGE).id))
        assert.equal(ids.size, 100)
    })

    it('returns undefined for an unknown ID', () => {
        assert.equal(
            createConversationStore().get('550e8400-e29b-41d4-a716-446655440000'),
            undefined,
        )
    })

    it('replaces the messages and usage of an existing conversation together', () => {
        const store = createConversationStore()
        const { id } = store.create(TURN, USAGE)
        const longer: LlmMessage[] = [...TURN, { role: 'user', content: 'Shorter?' }]
        const moreUsage = { ...USAGE, totalTokens: 99, unreportedTurns: 1 }

        store.update(id, longer, moreUsage)
        assert.deepEqual(store.get(id)?.messages, longer)
        assert.deepEqual(store.get(id)?.usage, moreUsage)
    })

    it('refuses to update an unknown conversation', () => {
        assert.throws(
            () => createConversationStore().update('missing', TURN, USAGE),
            /does not exist/,
        )
    })

    it('keeps conversations isolated, including their usage', () => {
        const store = createConversationStore()
        const first = store.create(TURN, USAGE)
        const second = store.create([{ role: 'user', content: 'Other' }], EMPTY_CONVERSATION_USAGE)

        store.update(first.id, [...TURN, ...TURN], { ...USAGE, totalTokens: 500 })
        assert.deepEqual(store.get(second.id)?.messages, [{ role: 'user', content: 'Other' }])
        assert.deepEqual(store.get(second.id)?.usage, EMPTY_CONVERSATION_USAGE)
    })

    it('keeps separate store instances independent', () => {
        const a = createConversationStore()
        const b = createConversationStore()
        const { id } = a.create(TURN, USAGE)
        assert.equal(b.get(id), undefined)
    })

    it('is not affected by later changes to the input array, messages or usage', () => {
        const store = createConversationStore()
        const input: LlmMessage[] = [{ role: 'user', content: 'Original' }]
        const usage: Record<keyof ConversationUsage, number> = { ...USAGE }
        const { id } = store.create(input, usage)

        input.push({ role: 'user', content: 'Injected' })
        input[0].content = 'Changed'
        usage.totalTokens = 0
        assert.deepEqual(store.get(id)?.messages, [{ role: 'user', content: 'Original' }])
        assert.equal(store.get(id)?.usage.totalTokens, 30)
    })

    it('returns frozen state that callers cannot mutate', () => {
        const store = createConversationStore()
        const conversation = store.create(TURN, USAGE)

        assert.ok(Object.isFrozen(conversation))
        assert.ok(Object.isFrozen(conversation.messages))
        assert.ok(conversation.messages.every((message) => Object.isFrozen(message)))
        assert.ok(Object.isFrozen(conversation.usage))
        assert.throws(() => {
            ;(conversation.messages as LlmMessage[]).push({ role: 'user', content: 'x' })
        }, TypeError)
        assert.throws(() => {
            ;(conversation.usage as { totalTokens: number }).totalTokens = 0
        }, TypeError)
    })
})
