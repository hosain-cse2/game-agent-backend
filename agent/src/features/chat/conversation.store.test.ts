import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { LlmMessage } from '../../integrations/llm/llm.types'
import { createConversationStore } from './conversation.store'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const TURN: LlmMessage[] = [
    { role: 'user', content: 'Recommend an RPG' },
    { role: 'assistant', content: 'Try Hades.' },
]

describe('createConversationStore', () => {
    it('creates a conversation with a new UUID and returns it from get()', () => {
        const store = createConversationStore()
        const conversation = store.create(TURN)

        assert.match(conversation.id, UUID_PATTERN)
        assert.deepEqual(conversation.messages, TURN)
        assert.equal(store.get(conversation.id), conversation)
    })

    it('gives every conversation a unique ID', () => {
        const store = createConversationStore()
        const ids = new Set(Array.from({ length: 100 }, () => store.create(TURN).id))
        assert.equal(ids.size, 100)
    })

    it('returns undefined for an unknown ID', () => {
        assert.equal(
            createConversationStore().get('550e8400-e29b-41d4-a716-446655440000'),
            undefined,
        )
    })

    it('replaces the messages of an existing conversation', () => {
        const store = createConversationStore()
        const { id } = store.create(TURN)
        const longer: LlmMessage[] = [...TURN, { role: 'user', content: 'Shorter?' }]

        store.update(id, longer)
        assert.deepEqual(store.get(id)?.messages, longer)
    })

    it('refuses to update an unknown conversation', () => {
        assert.throws(() => createConversationStore().update('missing', TURN), /does not exist/)
    })

    it('keeps conversations isolated', () => {
        const store = createConversationStore()
        const first = store.create(TURN)
        const second = store.create([{ role: 'user', content: 'Other' }])

        store.update(first.id, [...TURN, ...TURN])
        assert.deepEqual(store.get(second.id)?.messages, [{ role: 'user', content: 'Other' }])
    })

    it('keeps separate store instances independent', () => {
        const a = createConversationStore()
        const b = createConversationStore()
        const { id } = a.create(TURN)
        assert.equal(b.get(id), undefined)
    })

    it('is not affected by later changes to the input array or messages', () => {
        const store = createConversationStore()
        const input: LlmMessage[] = [{ role: 'user', content: 'Original' }]
        const { id } = store.create(input)

        input.push({ role: 'user', content: 'Injected' })
        input[0].content = 'Changed'
        assert.deepEqual(store.get(id)?.messages, [{ role: 'user', content: 'Original' }])
    })

    it('returns frozen state that callers cannot mutate', () => {
        const store = createConversationStore()
        const conversation = store.create(TURN)

        assert.ok(Object.isFrozen(conversation))
        assert.ok(Object.isFrozen(conversation.messages))
        assert.ok(conversation.messages.every((message) => Object.isFrozen(message)))
        assert.throws(() => {
            ;(conversation.messages as LlmMessage[]).push({ role: 'user', content: 'x' })
        }, TypeError)
    })
})
