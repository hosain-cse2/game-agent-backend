import { z } from 'zod'
import { LlmError } from './llm.errors'
import type { LlmOutputFormat, LlmProvider, LlmRequest, LlmResponse } from './llm.types'

// The validated value plus the usual inference metadata (model, usage).
export type StructuredResponse<T> = Omit<LlmResponse, 'text'> & { data: T }

// Converts a Zod schema into the output format sent with a request. Also use it
// to reserve the schema's tokens in selectContext().
//
// Keep schemas simple: providers support only a subset of JSON Schema. Gemini
// documents type, properties, required, additionalProperties, enum, items,
// prefixItems, min/maxItems, minimum, maximum, anyOf, oneOf, $ref, $defs, format,
// title and description. Not on that list: string lengths, patterns, const and
// exclusive bounds. Refinements are never part of the JSON Schema. Zod still
// enforces all of these afterwards, but the model may not know about them, so
// state such rules in the prompt or in .describe() too.
export const toJsonOutputFormat = (schema: z.ZodType): LlmOutputFormat => {
    try {
        // 'input', because the model writes what Zod will receive: the value
        // before any defaults or transforms are applied.
        return { type: 'json', schema: z.toJSONSchema(schema, { io: 'input' }) }
    } catch (error) {
        // A bug in our own schema (e.g. z.date()), not an LLM failure.
        throw new Error('The output schema cannot be converted to JSON Schema', { cause: error })
    }
}

// Runs one inference and returns its output parsed and validated by `schema`.
// Provider errors pass through unchanged. Unusable output becomes an LlmError that
// keeps the model and usage, because those tokens were consumed. It never contains
// the output itself: JSON.parse and Zod messages can quote it, so they are dropped.
export const generateStructured = async <Schema extends z.ZodType>(
    llm: LlmProvider,
    // Without tools: a tool call instead of JSON would only fail as invalid_json.
    request: Omit<LlmRequest, 'outputFormat' | 'tools' | 'toolChoice'>,
    schema: Schema,
): Promise<StructuredResponse<z.output<Schema>>> => {
    const outputFormat = toJsonOutputFormat(schema)
    const { text, ...inference } = await llm.generate({ ...request, outputFormat })

    let json: unknown
    try {
        json = JSON.parse(text)
    } catch {
        throw new LlmError({ kind: 'invalid_json', retryable: false, inference })
    }

    // safeParse, not parse: a ZodError would be mistaken for a client error (400).
    // Async, so schemas with async refinements work too.
    const result = await schema.safeParseAsync(json)
    if (!result.success) {
        throw new LlmError({ kind: 'schema_mismatch', retryable: false, inference })
    }
    return { ...inference, data: result.data }
}
