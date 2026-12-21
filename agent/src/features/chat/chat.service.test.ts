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
    TokenUsage,
} from '../../integrations/llm/llm.types'
import type { Logger } from '../../core/logging/logger'
import {
    createChatService,
    MAX_OUTPUT_TOKENS,
    MESSAGE_TOO_LONG,
    SYSTEM_PROMPT,
    TEMPERATURE,
} from './chat.service'
import type { ContextConfig } from './context.config'
import { DEFAULT_CONTEXT_CONFIG } from './context.config'
import { createConversationStore } from './conversation.store'
import { EMPTY_CONVERSATION_USAGE } from './conversation.usage'
import { estimateTextTokens } from './token.estimator'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UNKNOWN_ID = '550e8400-e29b-41d4-a716-446655440000'

const user = (content: string): LlmMessage => ({ role: 'user', content })
const assistant = (content: string): LlmMessage => ({ role: 'assistant', content })
const reply = (text: string, usage?: TokenUsage): LlmResponse =>
    usage === undefined ? { text, model: 'fake-model' } : { text, model: 'fake-model', usage }
const tokens = (inputTokens: number, outputTokens: number, totalTokens: number): TokenUsage => ({
    inputTokens,
    outputTokens,
    totalTokens,
})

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
// A fake logger records every log call instead of printing it.
// Without `contextConfig`, the service uses DEFAULT_CONTEXT_CONFIG.
const setup = (contextConfig?: ContextConfig) => {
    const requests: LlmRequest[] = []
    let next = (): Promise<LlmResponse> => Promise.resolve(reply('Reply'))
    const llm: LlmProvider = {
        generate: (request) => {
            requests.push(request)
            return next()
        },
    }
    const logs: unknown[][] = []
    const logger: Logger = { info: (...args: unknown[]) => void logs.push(args) }
    const conversations = createConversationStore()
    const chat = createChatService({ llm, conversations, logger, contextConfig })

    return {
        chat,
        conversations,
        requests,
        logs,
        logger,
        replyWith: (text: string, usage?: TokenUsage) => {
            next = () => Promise.resolve(reply(text, usage))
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

            // Exactly as before Stage 7, plus the run's deadline signal; no tools.
            assert.equal(requests.length, 1)
            const { signal, ...request } = requests[0]
            assert.ok(signal instanceof AbortSignal)
            assert.deepEqual(request, {
                systemPrompt: SYSTEM_PROMPT,
                messages: [user('Recommend an RPG')],
                temperature: TEMPERATURE,
                maxOutputTokens: MAX_OUTPUT_TOKENS,
            })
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

    describe('token usage', () => {
        it('accumulates reported usage across turns, keeping the provider total', async () => {
            const { chat, conversations, replyWith } = setup()
            replyWith('R1', tokens(12, 4, 30))
            const { conversationId } = await chat.sendMessage({ message: 'U1' })
            assert.deepEqual(conversations.get(conversationId)?.usage, {
                inputTokens: 12,
                outputTokens: 4,
                totalTokens: 30,
                reportedTurns: 1,
                unreportedTurns: 0,
            })

            replyWith('R2', tokens(40, 6, 50))
            await chat.sendMessage({ conversationId, message: 'U2' })
            replyWith('R3', tokens(70, 5, 75))
            await chat.sendMessage({ conversationId, message: 'U3' })

            assert.deepEqual(conversations.get(conversationId)?.usage, {
                inputTokens: 122,
                outputTokens: 15,
                totalTokens: 155, // not 122 + 15
                reportedTurns: 3,
                unreportedTurns: 0,
            })
        })

        it('marks accounting incomplete when a turn reports no usage', async () => {
            const { chat, conversations, replyWith } = setup()
            replyWith('R1', tokens(10, 2, 12))
            const { conversationId } = await chat.sendMessage({ message: 'U1' })
            replyWith('R2') // provider reported no usage
            await chat.sendMessage({ conversationId, message: 'U2' })

            assert.deepEqual(conversations.get(conversationId)?.usage, {
                inputTokens: 10,
                outputTokens: 2,
                totalTokens: 12,
                reportedTurns: 1,
                unreportedTurns: 1,
            })
        })

        it('keeps usage separate per conversation', async () => {
            const { chat, conversations, replyWith } = setup()
            replyWith('A', tokens(10, 1, 11))
            const a = await chat.sendMessage({ message: 'A' })
            replyWith('B', tokens(500, 50, 550))
            const b = await chat.sendMessage({ message: 'B' })
            replyWith('A2', tokens(20, 2, 22))
            await chat.sendMessage({ conversationId: a.conversationId, message: 'A2' })

            assert.equal(conversations.get(a.conversationId)?.usage.totalTokens, 33)
            assert.equal(conversations.get(b.conversationId)?.usage.totalTokens, 550)
        })

        it('adds nothing when inference fails, and counts the retry once', async () => {
            const { chat, conversations, replyWith, failWith } = setup()
            replyWith('R1', tokens(10, 2, 12))
            const { conversationId } = await chat.sendMessage({ message: 'U1' })
            const before = conversations.get(conversationId)?.usage

            failWith(new LlmError({ kind: 'incomplete', retryable: false, reason: 'MAX_TOKENS' }))
            await assert.rejects(chat.sendMessage({ conversationId, message: 'U2' }), LlmError)
            assert.equal(conversations.get(conversationId)?.usage, before)

            replyWith('R2', tokens(20, 3, 23))
            await chat.sendMessage({ conversationId, message: 'U2' })
            assert.deepEqual(conversations.get(conversationId)?.usage, {
                inputTokens: 30,
                outputTokens: 5,
                totalTokens: 35,
                reportedTurns: 2,
                unreportedTurns: 0,
            })
        })

        it('counts nothing for a request rejected with 409', async () => {
            const { chat, conversations, replyWith, hold } = setup()
            replyWith('R1', tokens(10, 2, 12))
            const { conversationId } = await chat.sendMessage({ message: 'U1' })
            const pending = hold()

            const first = chat.sendMessage({ conversationId, message: 'U2' })
            await assert.rejects(
                chat.sendMessage({ conversationId, message: 'U3' }),
                isHttpError(409),
            )
            pending.resolve(reply('R2', tokens(20, 3, 23)))
            await first

            assert.equal(conversations.get(conversationId)?.usage.totalTokens, 35)
            assert.equal(conversations.get(conversationId)?.usage.reportedTurns, 2)
        })

        it('logs per-turn and cumulative usage without message content or the full ID', async () => {
            const { chat, logs, replyWith } = setup()
            replyWith('Secret reply', tokens(12, 4, 30))
            const { conversationId } = await chat.sendMessage({ message: 'Secret question' })
            replyWith('Another secret')
            await chat.sendMessage({ conversationId, message: 'Second secret' })
            const shortId = conversationId.slice(0, 8)
            // Default estimation: ceil(length / 3) + 4 per message, plus the system prompt.
            const systemTokens = estimateTextTokens(SYSTEM_PROMPT, DEFAULT_CONTEXT_CONFIG)
            const budgets = { effectiveInputBudget: 7372, inputTokenBudget: 8192 }

            assert.deepEqual(logs, [
                [
                    'LLM usage',
                    {
                        conversationId: shortId,
                        model: 'fake-model',
                        turn: tokens(12, 4, 30),
                        conversation: {
                            ...tokens(12, 4, 30),
                            reportedTurns: 1,
                            unreportedTurns: 0,
                        },
                        context: {
                            estimatedInputTokens: systemTokens + 9, // 'Secret question'
                            actualInputTokens: 12,
                            ...budgets,
                            includedTurns: 0,
                            excludedTurns: 0,
                            actualExceededInputBudget: false,
                        },
                    },
                ],
                [
                    'LLM usage',
                    {
                        conversationId: shortId,
                        model: 'fake-model',
                        turn: 'unreported',
                        conversation: {
                            ...tokens(12, 4, 30),
                            reportedTurns: 1,
                            unreportedTurns: 1,
                        },
                        context: {
                            // Turn 1 (9 + 8 for 'Secret reply') + 'Second secret' (9).
                            estimatedInputTokens: systemTokens + 9 + 8 + 9,
                            actualInputTokens: 'unreported',
                            ...budgets,
                            includedTurns: 1,
                            excludedTurns: 0,
                            actualExceededInputBudget: 'unreported',
                        },
                    },
                ],
            ])
            assert.doesNotMatch(JSON.stringify(logs), /[Ss]ecret/)
            assert.ok(!JSON.stringify(logs).includes(conversationId))
        })

        it('logs nothing when inference fails', async () => {
            const { chat, logs, failWith } = setup()
            failWith(new LlmError({ kind: 'timeout', retryable: true }))
            await assert.rejects(chat.sendMessage({ message: 'U1' }), LlmError)
            assert.equal(logs.length, 0)
        })

        it('still returns and keeps a saved turn when logging throws', async (t: TestContext) => {
            const { chat, conversations, logger, replyWith } = setup()
            t.mock.method(logger, 'info', () => {
                throw new Error('log sink is down')
            })
            replyWith('R1', tokens(10, 2, 12))
            const first = await chat.sendMessage({ message: 'U1' })
            replyWith('R2', tokens(20, 3, 23))

            const second = await chat.sendMessage({
                conversationId: first.conversationId,
                message: 'U2',
            })

            assert.equal(second.message.content, 'R2')
            const saved = conversations.get(first.conversationId)
            assert.equal(saved?.messages.length, 4)
            assert.equal(saved?.usage.totalTokens, 35)
        })

        it('starts a new conversation from empty usage', async () => {
            const { chat, conversations, replyWith } = setup()
            replyWith('R1')
            const { conversationId } = await chat.sendMessage({ message: 'U1' })
            assert.deepEqual(conversations.get(conversationId)?.usage, {
                ...EMPTY_CONVERSATION_USAGE,
                unreportedTurns: 1,
            })
        })
    })

    describe('context selection', () => {
        // 1 character = 1 estimated token, no overhead or margin. The budget fits the
        // system prompt, a 2-character message and exactly one turn of 'Ux' + 'Rx'.
        const SYSTEM_TOKENS = SYSTEM_PROMPT.length
        const ONE_TURN = { charactersPerToken: 1, messageOverheadTokens: 0, safetyMargin: 0 }
        const oneTurnBudget = (): ContextConfig => ({
            ...ONE_TURN,
            inputTokenBudget: SYSTEM_TOKENS + 2 + 4,
        })
        const contextLog = (logs: unknown[][], index: number) =>
            (logs[index][1] as { context: Record<string, unknown> }).context

        // Sends U1..Un, each answered with R1..Rn, in one conversation.
        const converse = async (chat: ReturnType<typeof setup>, turns: number) => {
            chat.replyWith('R1')
            const { conversationId } = await chat.chat.sendMessage({ message: 'U1' })
            for (let n = 2; n <= turns; n++) {
                chat.replyWith(`R${n}`)
                await chat.chat.sendMessage({ conversationId, message: `U${n}` })
            }
            return conversationId
        }

        it('sends only the selected context while storing the complete history', async () => {
            const service = setup(oneTurnBudget())
            const conversationId = await converse(service, 4)

            // Each request carried only the newest turn that fits, then the new message.
            assert.deepEqual(
                service.requests.map((request) => request.messages),
                [
                    [user('U1')],
                    [user('U1'), assistant('R1'), user('U2')],
                    [user('U2'), assistant('R2'), user('U3')],
                    [user('U3'), assistant('R3'), user('U4')],
                ],
            )
            // The system prompt is still sent separately, never as a message.
            assert.ok(service.requests.every((request) => request.systemPrompt === SYSTEM_PROMPT))
            // Regression: trimming what is sent never trims what is stored.
            assert.deepEqual(service.conversations.get(conversationId)?.messages, [
                user('U1'),
                assistant('R1'),
                user('U2'),
                assistant('R2'),
                user('U3'),
                assistant('R3'),
                user('U4'),
                assistant('R4'),
            ])
        })

        it('appends exactly one complete turn per successful inference', async () => {
            const service = setup(oneTurnBudget())
            const conversationId = await converse(service, 3)
            const before = service.conversations.get(conversationId)?.messages ?? []

            service.replyWith('R4')
            await service.chat.sendMessage({ conversationId, message: 'U4' })

            assert.deepEqual(service.conversations.get(conversationId)?.messages, [
                ...before,
                user('U4'),
                assistant('R4'),
            ])
        })

        it('rejects a first message over the budget with 400, without calling the LLM', async () => {
            const service = setup({ ...ONE_TURN, inputTokenBudget: SYSTEM_TOKENS + 2 })
            await assert.rejects(service.chat.sendMessage({ message: 'U1 too long' }), (error) => {
                assert.ok(isHttpError(400)(error))
                assert.equal((error as HttpError).message, MESSAGE_TOO_LONG)
                return true
            })
            assert.equal(service.requests.length, 0)
        })

        it('rejects a follow-up over the budget, keeps history and releases the conversation', async () => {
            const service = setup(oneTurnBudget())
            const conversationId = await converse(service, 2)
            const before = service.conversations.get(conversationId)

            await assert.rejects(
                service.chat.sendMessage({ conversationId, message: 'far too long' }),
                isHttpError(400),
            )

            assert.equal(service.requests.length, 2)
            assert.equal(service.conversations.get(conversationId), before)
            // Not left in flight: the next valid message is accepted.
            service.replyWith('R3')
            await service.chat.sendMessage({ conversationId, message: 'U3' })
            assert.equal(service.conversations.get(conversationId)?.messages.length, 6)
        })

        it('keeps the complete history and usage when trimmed inference fails', async () => {
            const service = setup(oneTurnBudget())
            const conversationId = await converse(service, 3)
            const before = service.conversations.get(conversationId)

            service.failWith(new LlmError({ kind: 'network', retryable: true }))
            await assert.rejects(
                service.chat.sendMessage({ conversationId, message: 'U4' }),
                LlmError,
            )

            assert.equal(service.conversations.get(conversationId), before)
            assert.equal(before?.messages.length, 6)
            // Released after the failure.
            service.replyWith('R4')
            await service.chat.sendMessage({ conversationId, message: 'U4' })
        })

        it('accumulates the reported usage of trimmed requests as before', async () => {
            const service = setup(oneTurnBudget())
            service.replyWith('R1', tokens(100, 5, 110))
            const { conversationId } = await service.chat.sendMessage({ message: 'U1' })
            service.replyWith('R2', tokens(120, 6, 130))
            await service.chat.sendMessage({ conversationId, message: 'U2' })
            service.replyWith('R3') // no usage reported
            await service.chat.sendMessage({ conversationId, message: 'U3' })

            assert.deepEqual(service.conversations.get(conversationId)?.usage, {
                inputTokens: 220,
                outputTokens: 11,
                totalTokens: 240,
                reportedTurns: 2,
                unreportedTurns: 1,
            })
        })

        it('logs estimated tokens and included/excluded turns, keeping missing usage unreported', async () => {
            const service = setup(oneTurnBudget())
            await converse(service, 3)

            assert.deepEqual(contextLog(service.logs, 2), {
                estimatedInputTokens: SYSTEM_TOKENS + 2 + 4,
                actualInputTokens: 'unreported',
                effectiveInputBudget: SYSTEM_TOKENS + 6,
                inputTokenBudget: SYSTEM_TOKENS + 6,
                includedTurns: 1,
                excludedTurns: 1,
                actualExceededInputBudget: 'unreported',
            })
        })

        it('keeps a successful reply whose actual usage exceeds the budget, and records it', async () => {
            const config = oneTurnBudget()
            const service = setup(config)
            service.replyWith(
                'R1',
                tokens(config.inputTokenBudget + 1, 2, config.inputTokenBudget + 3),
            )

            const response = await service.chat.sendMessage({ message: 'U1' })

            assert.equal(response.message.content, 'R1')
            assert.equal(service.requests.length, 1) // not retried
            assert.equal(service.conversations.get(response.conversationId)?.messages.length, 2)
            assert.equal(
                service.conversations.get(response.conversationId)?.usage.inputTokens,
                config.inputTokenBudget + 1,
            )
            assert.equal(contextLog(service.logs, 0).actualExceededInputBudget, true)
        })

        it('refuses to start with an invalid context configuration', () => {
            const build = (contextConfig: ContextConfig) => () =>
                createChatService({
                    llm: { generate: () => Promise.reject(new Error()) },
                    conversations: createConversationStore(),
                    contextConfig,
                })

            assert.throws(
                build({ ...DEFAULT_CONTEXT_CONFIG, safetyMargin: 1 }),
                /Invalid context configuration/,
            )
            assert.throws(
                build({ ...DEFAULT_CONTEXT_CONFIG, inputTokenBudget: NaN }),
                /Invalid context configuration/,
            )
            // A system prompt that can never fit is a server error, found at startup.
            assert.throws(
                build({ ...ONE_TURN, inputTokenBudget: SYSTEM_TOKENS - 1 }),
                /the system prompt and tool definitions alone exceed the effective input budget/,
            )
            assert.doesNotThrow(build({ ...ONE_TURN, inputTokenBudget: SYSTEM_TOKENS }))
        })
    })
})
