import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TestContext } from 'node:test'
import { HttpError } from '../../core/errors/http-error'
import { LlmError } from '../../integrations/llm/llm.errors'
import type {
    LlmMessage,
    LlmProvider,
    LlmRequest,
    LlmResponse,
} from '../../integrations/llm/llm.types'
import { createChatService, MAX_OUTPUT_TOKENS, SYSTEM_PROMPT, TEMPERATURE } from './chat.service'
import { createConversationStore } from './conversation.store'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UNKNOWN_ID = '550e8400-e29b-41d4-a716-446655440000'

const user = (content: string): LlmMessage => ({ role: 'user', content })
const assistant = (content: string): LlmMessage => ({ role: 'assistant', content })
const reply = (text: string): LlmResponse => ({ text, model: 'fake-model' })

// A promise the test resolves or rejects later, to hold a request "in flight".
const deferred = () => {
    let resolve: (value: LlmResponse) => void = () => {}
    let reject: (error: unknown) => void = () => {}
    const promise = new Promise<LlmResponse>((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

// A fake LLM: records every request and answers with whatever `next` returns.
const setup = () => {
    const requests: LlmRequest[] = []
    let next = (): Promise<LlmResponse> => Promise.resolve(reply('Reply'))
    const llm: LlmProvider = {
        generate: (request) => {
            requests.push(request)
            return next()
        },
    }
    const conversations = createConversationStore()
    const chat = createChatService({ llm, conversations })

    return {
        chat,
        conversations,
        requests,
        replyWith: (text: string) => {
            next = () => Promise.resolve(reply(text))
        },
        failWith: (error: Error) => {
            next = () => Promise.reject(error)
        },
        hold: () => {
            const pending = deferred()
            next = () => pending.promise
            return pending
        },
    }
}

const isHttpError = (status: number) => (error: unknown) =>
    error instanceof HttpError && error.status === status

describe('createChatService', () => {
    describe('first message', () => {
        it('sends the system prompt, settings and the message, then creates a conversation', async () => {
            const { chat, conversations, requests, replyWith } = setup()
            replyWith('Try Hades.')

            const response = await chat.sendMessage({ message: 'Recommend an RPG' })

            assert.deepEqual(requests, [
                {
                    systemPrompt: SYSTEM_PROMPT,
                    messages: [user('Recommend an RPG')],
                    temperature: TEMPERATURE,
                    maxOutputTokens: MAX_OUTPUT_TOKENS,
                },
            ])
            assert.match(response.conversationId, UUID_PATTERN)
            assert.deepEqual(conversations.get(response.conversationId)?.messages, [
                user('Recommend an RPG'),
                assistant('Try Hades.'),
            ])
        })

        it('returns the trimmed reply as a new assistant chat message', async () => {
            const { chat, replyWith } = setup()
            replyWith('\nTry Hades.\n\n')

            const first = await chat.sendMessage({ message: 'hi' })
            const second = await chat.sendMessage({ message: 'hi' })

            assert.equal(first.message.role, 'assistant')
            assert.equal(first.message.content, 'Try Hades.')
            assert.match(first.message.id, UUID_PATTERN)
            assert.equal(new Date(first.message.createdAt).toISOString(), first.message.createdAt)
            assert.notEqual(first.message.id, second.message.id)
            assert.notEqual(first.conversationId, second.conversationId)
        })

        it('does not create a conversation when the first inference fails', async (t: TestContext) => {
            const { chat, conversations, failWith } = setup()
            const create = t.mock.method(conversations, 'create')
            const error = new LlmError({ kind: 'timeout', retryable: true })
            failWith(error)

            // The provider error passes through unchanged.
            await assert.rejects(chat.sendMessage({ message: 'hi' }), (thrown) => thrown === error)
            assert.equal(create.mock.callCount(), 0)
        })
    })

    describe('follow-up messages', () => {
        it('sends the full ordered history plus the new message, then stores the turn', async () => {
            const { chat, conversations, requests, replyWith } = setup()
            replyWith('R1')
            const { conversationId } = await chat.sendMessage({ message: 'U1' })
            replyWith('R2')

            const response = await chat.sendMessage({ conversationId, message: 'U2' })

            assert.equal(response.conversationId, conversationId)
            assert.equal(response.message.content, 'R2')
            assert.deepEqual(requests[1].messages, [user('U1'), assistant('R1'), user('U2')])
            assert.equal(requests[1].systemPrompt, SYSTEM_PROMPT)
            assert.deepEqual(conversations.get(conversationId)?.messages, [
                user('U1'),
                assistant('R1'),
                user('U2'),
                assistant('R2'),
            ])
        })

        it('keeps the history of different conversations separate', async () => {
            const { chat, requests, replyWith } = setup()
            replyWith('About A')
            const a = await chat.sendMessage({ message: 'Topic A' })
            replyWith('About B')
            await chat.sendMessage({ message: 'Topic B' })

            await chat.sendMessage({ conversationId: a.conversationId, message: 'More A' })

            assert.deepEqual(requests[2].messages, [
                user('Topic A'),
                assistant('About A'),
                user('More A'),
            ])
        })

        it('rejects an unknown conversation with 404 without calling the LLM', async () => {
            const { chat, requests } = setup()
            await assert.rejects(
                chat.sendMessage({ conversationId: UNKNOWN_ID, message: 'hi' }),
                isHttpError(404),
            )
            assert.equal(requests.length, 0)
        })

        for (const error of [
            new LlmError({ kind: 'timeout', retryable: true }),
            new LlmError({ kind: 'invalid_response', retryable: false }),
        ]) {
            it(`leaves history unchanged when inference fails (${error.kind})`, async () => {
                const { chat, conversations, failWith, replyWith } = setup()
                replyWith('R1')
                const { conversationId } = await chat.sendMessage({ message: 'U1' })
                const before = conversations.get(conversationId)?.messages
                failWith(error)

                await assert.rejects(
                    chat.sendMessage({ conversationId, message: 'U2' }),
                    (thrown) => thrown === error,
                )
                assert.deepEqual(conversations.get(conversationId)?.messages, before)
                assert.deepEqual(before, [user('U1'), assistant('R1')])
            })
        }
    })

    describe('concurrent requests', () => {
        it('rejects a second request to a busy conversation with 409 and keeps history consistent', async () => {
            const { chat, conversations, requests, replyWith, hold } = setup()
            replyWith('R1')
            const { conversationId } = await chat.sendMessage({ message: 'U1' })
            const pending = hold()

            const first = chat.sendMessage({ conversationId, message: 'U2' })
            await assert.rejects(
                chat.sendMessage({ conversationId, message: 'U3' }),
                isHttpError(409),
            )
            pending.resolve(reply('R2'))
            await first

            assert.equal(requests.length, 2) // the rejected request never reached the LLM
            assert.deepEqual(conversations.get(conversationId)?.messages, [
                user('U1'),
                assistant('R1'),
                user('U2'),
                assistant('R2'),
            ])
        })

        it('lets different conversations wait for replies at the same time', async () => {
            const { chat, replyWith, hold } = setup()
            replyWith('R')
            const a = await chat.sendMessage({ message: 'A' })
            const b = await chat.sendMessage({ message: 'B' })
            const pending = hold()

            const both = Promise.all([
                chat.sendMessage({ conversationId: a.conversationId, message: 'A2' }),
                chat.sendMessage({ conversationId: b.conversationId, message: 'B2' }),
            ])
            pending.resolve(reply('Done'))

            const [replyA, replyB] = await both
            assert.equal(replyA.conversationId, a.conversationId)
            assert.equal(replyB.conversationId, b.conversationId)
        })

        it('releases the conversation after a failed request', async () => {
            const { chat, conversations, replyWith, failWith } = setup()
            replyWith('R1')
            const { conversationId } = await chat.sendMessage({ message: 'U1' })
            failWith(new LlmError({ kind: 'network', retryable: true }))
            await assert.rejects(chat.sendMessage({ conversationId, message: 'U2' }), LlmError)

            replyWith('R2')
            await chat.sendMessage({ conversationId, message: 'U2 again' })

            assert.deepEqual(conversations.get(conversationId)?.messages, [
                user('U1'),
                assistant('R1'),
                user('U2 again'),
                assistant('R2'),
            ])
        })
    })
})
