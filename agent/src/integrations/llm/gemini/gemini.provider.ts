import { isRetryableStatus, LlmError } from '../llm.errors'
import type {
    LlmMessage,
    LlmOutputFormat,
    LlmProvider,
    LlmRequest,
    LlmResponse,
    TokenUsage,
} from '../llm.types'
import type { GeminiContent, GeminiRequest, GeminiResponse } from './gemini.schema'
import { geminiResponseSchema } from './gemini.schema'

const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/models'

// Below the frontend's 60s timeout, so the user gets our clean 504 message
// instead of the browser giving up first.
const GEMINI_TIMEOUT_MS = 45_000

export type GeminiProviderConfig = {
    apiKey: string
    model: string
}

// ---- Request mapping: provider-independent → Gemini ----

const toGeminiRole = (role: LlmMessage['role']): GeminiContent['role'] =>
    role === 'assistant' ? 'model' : 'user'

type GeminiResponseFormat = NonNullable<GeminiRequest['generationConfig']>['responseFormat']

// Free-form text is Gemini's default, so it needs no configuration.
const toGeminiResponseFormat = (format: LlmOutputFormat | undefined): GeminiResponseFormat =>
    format?.type === 'json'
        ? { text: { mimeType: 'APPLICATION_JSON', schema: format.schema } }
        : undefined

const toGeminiRequest = (request: LlmRequest): GeminiRequest => ({
    // Undefined fields are dropped by JSON.stringify.
    system_instruction:
        request.systemPrompt === undefined
            ? undefined
            : { parts: [{ text: request.systemPrompt }] },
    contents: request.messages.map((message) => ({
        role: toGeminiRole(message.role),
        parts: [{ text: message.content }],
    })),
    generationConfig: {
        temperature: request.temperature,
        maxOutputTokens: request.maxOutputTokens,
        responseFormat: toGeminiResponseFormat(request.outputFormat),
    },
})

// ---- HTTP: send the request and read the body ----

// fetch() and body reading reject with a TimeoutError when the signal fires,
// and with a TypeError (or similar) when the connection fails or drops.
const toTransportError = (error: unknown): LlmError =>
    error instanceof DOMException && error.name === 'TimeoutError'
        ? new LlmError({ kind: 'timeout', retryable: true })
        : new LlmError({ kind: 'network', retryable: true })

// Releases the connection without reading a body we won't use.
const discardBody = async (response: Response): Promise<void> => {
    try {
        await response.body?.cancel()
    } catch {
        // Nothing useful to do: the request has already failed.
    }
}

// Returns the parsed JSON body as `unknown`: it is validated afterwards.
const postToGemini = async (
    url: string,
    apiKey: string,
    payload: GeminiRequest,
): Promise<unknown> => {
    // One signal covers the whole exchange: connecting, waiting and reading the body.
    const signal = AbortSignal.timeout(GEMINI_TIMEOUT_MS)

    let response: Response
    try {
        response = await fetch(url, {
            method: 'POST',
            headers: {
                // In a header, not the URL, so the key never appears in URLs or logs.
                'x-goog-api-key': apiKey,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
            signal,
        })
    } catch (error) {
        throw toTransportError(error)
    }

    // The error body is deliberately not read: it is never stored or logged.
    if (!response.ok) {
        await discardBody(response)
        throw new LlmError({
            kind: 'http',
            status: response.status,
            retryable: isRetryableStatus(response.status),
        })
    }

    // Read the body separately from parsing it, so a timeout or dropped
    // connection while reading is not mistaken for an invalid response.
    let text: string
    try {
        text = await response.text()
    } catch (error) {
        throw toTransportError(error)
    }

    try {
        const data: unknown = JSON.parse(text)
        return data
    } catch {
        throw new LlmError({ kind: 'invalid_response', retryable: false })
    }
}

// ---- Response mapping: Gemini → provider-independent ----

// The schema already turned missing or invalid metadata into undefined.
// totalTokens is Gemini's own total (it also counts thinking tokens), never a sum.
const toUsage = (metadata: GeminiResponse['usageMetadata']): TokenUsage | undefined =>
    metadata === undefined
        ? undefined
        : {
              inputTokens: metadata.promptTokenCount,
              outputTokens: metadata.candidatesTokenCount,
              totalTokens: metadata.totalTokenCount,
          }

const toLlmResponse = (data: unknown, configuredModel: string): LlmResponse => {
    // safeParse, not parse: a ZodError here would be mistaken for a client error (400).
    const result = geminiResponseSchema.safeParse(data)
    if (!result.success) {
        throw new LlmError({ kind: 'invalid_response', retryable: false })
    }
    const { candidates, promptFeedback, usageMetadata, modelVersion } = result.data

    // Also attached to the rejections below: those tokens were consumed too.
    const inference = { model: modelVersion ?? configuredModel, usage: toUsage(usageMetadata) }

    const candidate = candidates?.[0]
    if (candidate === undefined) {
        // No candidates usually means the prompt itself was blocked.
        throw new LlmError({
            kind: 'incomplete',
            retryable: false,
            reason: promptFeedback?.blockReason,
            inference,
        })
    }

    // Anything other than STOP (MAX_TOKENS, SAFETY, ...) means the answer is not
    // a complete, normal answer, so it is rejected rather than shown truncated.
    if (candidate.finishReason !== 'STOP') {
        throw new LlmError({
            kind: 'incomplete',
            retryable: false,
            reason: candidate.finishReason,
            inference,
        })
    }

    // Thought parts are the model's internal reasoning, not the answer.
    const text = (candidate.content?.parts ?? [])
        .filter((part) => part.thought !== true)
        .map((part) => part.text ?? '')
        .join('')

    if (text.trim() === '') {
        throw new LlmError({ kind: 'empty', retryable: false, inference })
    }

    return { text, ...inference }
}

// ---- Factory ----

// The returned provider keeps apiKey and model in its closure; nothing else
// can read them.
export const createGeminiProvider = ({ apiKey, model }: GeminiProviderConfig): LlmProvider => {
    const url = `${GEMINI_API_URL}/${encodeURIComponent(model)}:generateContent`

    const generate = async (request: LlmRequest): Promise<LlmResponse> => {
        const data = await postToGemini(url, apiKey, toGeminiRequest(request))
        return toLlmResponse(data, model)
    }

    return { generate }
}
