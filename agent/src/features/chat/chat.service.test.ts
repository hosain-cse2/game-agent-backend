import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LlmError } from '../../integrations/llm/llm.errors'
import type { LlmProvider, LlmRequest, LlmResponse } from '../../integrations/llm/llm.types'
import { generateReply, MAX_OUTPUT_TOKENS, SYSTEM_PROMPT, TEMPERATURE } from './chat.service'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// A fake provider: returns a fixed result and records every request it receives.
const createFakeProvider = (result: LlmResponse | Error) => {
    const requests: LlmRequest[] = []
    const provider: LlmProvider = {
        generate: (request) => {
            requests.push(request)
            return result instanceof Error ? Promise.reject(result) : Promise.resolve(result)
        },
    }
    return { provider, requests }
}

const RESPONSE: LlmResponse = { text: 'Try Hades.', model: 'fake-model' }

describe('generateReply', () => {
    it('sends the system prompt, settings and only the current message', async () => {
        const { provider, requests } = createFakeProvider(RESPONSE)
        await generateReply(provider, 'Recommend an RPG')

        assert.deepEqual(requests, [
            {
                systemPrompt: SYSTEM_PROMPT,
                messages: [{ role: 'user', content: 'Recommend an RPG' }],
                temperature: TEMPERATURE,
                maxOutputTokens: MAX_OUTPUT_TOKENS,
            },
        ])
        assert.equal(TEMPERATURE, 1)
        assert.equal(MAX_OUTPUT_TOKENS, 1024)
    })

    it('returns the generated text as an assistant chat message', async () => {
        const { provider } = createFakeProvider(RESPONSE)
        const reply = await generateReply(provider, 'Recommend an RPG')

        assert.equal(reply.role, 'assistant')
        assert.equal(reply.content, 'Try Hades.')
        assert.match(reply.id, UUID_PATTERN)
        assert.equal(new Date(reply.createdAt).toISOString(), reply.createdAt)
    })

    it('trims surrounding whitespace from the generated text', async () => {
        const { provider } = createFakeProvider({ ...RESPONSE, text: '\nTry Hades.\n\n' })
        const reply = await generateReply(provider, 'hi')
        assert.equal(reply.content, 'Try Hades.')
    })

    it('creates a new id for every reply', async () => {
        const { provider } = createFakeProvider(RESPONSE)
        const first = await generateReply(provider, 'hi')
        const second = await generateReply(provider, 'hi')
        assert.notEqual(first.id, second.id)
    })

    it('passes provider errors through unchanged', async () => {
        const error = new LlmError({ kind: 'timeout', retryable: true })
        const { provider } = createFakeProvider(error)
        await assert.rejects(generateReply(provider, 'hi'), (thrown) => thrown === error)
    })
})
