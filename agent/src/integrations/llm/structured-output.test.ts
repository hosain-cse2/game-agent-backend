import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { z } from 'zod'
import { LlmError } from './llm.errors'
import type { LlmProvider, LlmRequest, LlmResponse } from './llm.types'
import { generateStructured, toJsonOutputFormat } from './structured-output'

const USAGE = { inputTokens: 27, outputTokens: 16, totalTokens: 43 }
const REQUEST: LlmRequest = {
    systemPrompt: 'Answer in JSON.',
    messages: [{ role: 'user', content: 'hi' }],
    temperature: 1,
    maxOutputTokens: 100,
}
const personSchema = z.object({ name: z.string(), age: z.number() })

// A provider that answers with `result` and records what it was asked.
const fakeLlm = (result: string | Error, usage: LlmResponse['usage'] = USAGE) => {
    const requests: LlmRequest[] = []
    const llm: LlmProvider = {
        generate: (request) => {
            requests.push(request)
            return result instanceof Error
                ? Promise.reject(result)
                : Promise.resolve({ text: result, model: 'fake-model', usage })
        },
    }
    return { llm, requests }
}

describe('generateStructured', () => {
    it('returns typed, validated data with the model and usage', async () => {
        const { llm } = fakeLlm('{ "name": "Ada", "age": 36 }\n')
        const response = await generateStructured(llm, REQUEST, personSchema)

        // Fails type checking if `data` is not inferred from the schema.
        const age: number = response.data.age
        assert.equal(age, 36)
        assert.deepEqual(response, {
            data: { name: 'Ada', age: 36 },
            model: 'fake-model',
            usage: USAGE,
        })
    })

    it('makes one call, passing the request through with the JSON output format', async () => {
        const { llm, requests } = fakeLlm('{ "name": "Ada", "age": 36 }')
        await generateStructured(llm, REQUEST, personSchema)

        assert.deepEqual(requests, [{ ...REQUEST, outputFormat: toJsonOutputFormat(personSchema) }])
    })

    it('supports other schemas, returning the transformed value', async () => {
        const list = await generateStructured(
            fakeLlm('["a", "b"]').llm,
            REQUEST,
            z.array(z.string()),
        )
        assert.deepEqual(list.data, ['a', 'b'])

        const transformed = z.object({
            count: z.string().transform(Number),
            unit: z.enum(['h', 'm']).default('h'),
        })
        const { data } = await generateStructured(
            fakeLlm('{"count":"3"}').llm,
            REQUEST,
            transformed,
        )
        assert.deepEqual(data, { count: 3, unit: 'h' })
    })

    it('enforces rules the JSON Schema cannot express, including async ones', async () => {
        const schema = z.string().refine((value) => Promise.resolve(value === 'yes'))
        const ok = await generateStructured(fakeLlm('"yes"').llm, REQUEST, schema)
        assert.equal(ok.data, 'yes')
        await assert.rejects(generateStructured(fakeLlm('"no"').llm, REQUEST, schema), {
            kind: 'schema_mismatch',
        })
    })

    const unusable = [
        { name: 'text that is not JSON', text: 'SECRET answer', kind: 'invalid_json' },
        { name: 'truncated JSON', text: '{ "name": "SECRET', kind: 'invalid_json' },
        {
            name: 'JSON that does not match the schema',
            text: '{ "name": "SECRET", "age": "SECRET" }',
            kind: 'schema_mismatch',
        },
    ]
    for (const { name, text, kind } of unusable) {
        it(`rejects ${name}, keeping the usage but not the output`, async () => {
            const { llm, requests } = fakeLlm(text)
            await assert.rejects(generateStructured(llm, REQUEST, personSchema), (error) => {
                assert.ok(error instanceof LlmError)
                assert.equal(error.kind, kind)
                assert.equal(error.retryable, false)
                assert.deepEqual(error.inference, { model: 'fake-model', usage: USAGE })
                assert.equal(error.cause, undefined)
                assert.doesNotMatch(`${error.stack} ${JSON.stringify(error)}`, /SECRET/)
                return true
            })
            assert.equal(requests.length, 1) // no retry
        })
    }

    it('passes provider errors through unchanged', async () => {
        const providerError = new LlmError({ kind: 'http', retryable: true, status: 503 })
        await assert.rejects(
            generateStructured(fakeLlm(providerError).llm, REQUEST, personSchema),
            (error) => error === providerError,
        )
    })

    it('rejects a schema that cannot be converted before calling the LLM', async () => {
        const { llm, requests } = fakeLlm('{}')
        await assert.rejects(generateStructured(llm, REQUEST, z.object({ at: z.date() })), {
            name: 'Error',
            message: 'The output schema cannot be converted to JSON Schema',
        })
        assert.equal(requests.length, 0)
    })
})

describe('toJsonOutputFormat', () => {
    it('describes what the model must write: the value before defaults and transforms', () => {
        const format = toJsonOutputFormat(
            z.object({
                count: z.string().transform(Number),
                unit: z.enum(['h', 'm']).default('h'),
            }),
        )
        assert.deepEqual(format, {
            type: 'json',
            schema: {
                $schema: 'https://json-schema.org/draft/2020-12/schema',
                type: 'object',
                properties: {
                    count: { type: 'string' },
                    unit: { type: 'string', enum: ['h', 'm'], default: 'h' },
                },
                required: ['count'],
            },
        })
    })
})
