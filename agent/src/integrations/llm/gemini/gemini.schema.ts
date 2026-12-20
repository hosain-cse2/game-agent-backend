import { z } from 'zod'

// ---- Request: what we send. Our own data, so plain types are enough. ----

type GeminiTextPart = {
    text: string
}

type GeminiFunctionCallPart = {
    functionCall: { name: string; args?: unknown }
}

type GeminiFunctionResponsePart = {
    functionResponse: {
        name: string
        // Only when Gemini gave the call an id.
        id?: string
        response: Readonly<Record<string, unknown>>
    }
}

export type GeminiContent = {
    role: 'user' | 'model'
    // GeminiResponsePart: a model turn sent back exactly as Gemini returned it.
    parts: readonly (
        GeminiTextPart | GeminiFunctionCallPart | GeminiFunctionResponsePart | GeminiResponsePart
    )[]
}

export type GeminiFunctionCallingMode = 'AUTO' | 'ANY' | 'NONE'

export type GeminiRequest = {
    system_instruction?: { parts: GeminiTextPart[] }
    contents: GeminiContent[]
    tools?: {
        functionDeclarations: {
            name: string
            description: string
            parametersJsonSchema: Readonly<Record<string, unknown>>
        }[]
    }[]
    toolConfig?: { functionCallingConfig: { mode: GeminiFunctionCallingMode } }
    generationConfig?: {
        temperature?: number
        maxOutputTokens?: number
        // Replaces responseMimeType/responseSchema, which Gemini has deprecated.
        responseFormat?: {
            text: { mimeType: 'APPLICATION_JSON'; schema: Readonly<Record<string, unknown>> }
        }
    }
}

// ---- Response: what Gemini sends back. External data, so validated at runtime. ----
// Strict about the fields we use, lenient about the rest: unknown fields are
// ignored, and fields we can do without are optional, so a missing value is
// reported as a precise error later (e.g. "incomplete") instead of a schema failure.

// Loose: unknown fields such as thoughtSignature are kept, because a model turn
// with tool calls must be sent back to Gemini unchanged.
export const partSchema = z.looseObject({
    text: z.string().optional(),
    // true for the model's internal reasoning ("thought") parts.
    thought: z.boolean().optional(),
    functionCall: z
        .looseObject({
            name: z.string(),
            // Not always present: Gemini may leave calls without an id.
            id: z.string().optional(),
            // Model output: validated later by the tool's own schema.
            args: z.unknown().optional(),
        })
        .optional(),
})

export type GeminiResponsePart = z.infer<typeof partSchema>

const candidateSchema = z.object({
    content: z
        .object({
            parts: z.array(partSchema).optional(),
        })
        .optional(),
    finishReason: z.string().optional(),
})

const tokenCount = z.number().int().nonnegative()

// Usage is observational, so it must never reject a valid answer: if any of the
// three counts is missing or invalid, the whole usage becomes unknown (undefined).
// Other usage fields (thoughtsTokenCount, ...) are ignored.
const usageMetadataSchema = z
    .object({
        promptTokenCount: tokenCount,
        candidatesTokenCount: tokenCount,
        totalTokenCount: tokenCount,
    })
    .optional()
    .catch(undefined)

export const geminiResponseSchema = z.object({
    candidates: z.array(candidateSchema).optional(),
    // Present when the prompt itself was blocked; then there are no candidates.
    promptFeedback: z
        .object({
            blockReason: z.string().optional(),
        })
        .optional(),
    usageMetadata: usageMetadataSchema,
    modelVersion: z.string().optional(),
})

export type GeminiResponse = z.infer<typeof geminiResponseSchema>
