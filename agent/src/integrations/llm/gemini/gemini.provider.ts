import { isRetryableStatus, LlmError } from '../llm.errors'
import { z } from 'zod'
import type {
    LlmAssistantPart,
    LlmInferenceMessage,
    LlmOutputFormat,
    LlmProvider,
    LlmRequest,
    LlmResponse,
    LlmToolChoice,
    TokenUsage,
} from '../llm.types'
import type {
    GeminiContent,
    GeminiFunctionCallingMode,
    GeminiRequest,
    GeminiResponse,
    GeminiResponsePart,
} from './gemini.schema'
import { geminiResponseSchema, partSchema } from './gemini.schema'

const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/models'

// Below the frontend's 60s timeout, so the user gets our clean 504 message
// instead of the browser giving up first.
const GEMINI_TIMEOUT_MS = 45_000

export type GeminiProviderConfig = {
    apiKey: string
    model: string
}

// ---- Request mapping: provider-independent → Gemini ----

const FUNCTION_CALLING_MODES: Record<LlmToolChoice, GeminiFunctionCallingMode> = {
    auto: 'AUTO',
    required: 'ANY',
    none: 'NONE',
}

const modelPartsSchema = z.array(partSchema)

// Only this provider creates providerState, so invalid state is a bug, not bad input.
const parseProviderState = (state: unknown): GeminiResponsePart[] => {
    const result = modelPartsSchema.safeParse(state)
    if (!result.success) {
        throw new Error('The tool call message has invalid provider state')
    }
    return result.data
}

// Function responses echo the call's id only if Gemini gave it one; ids we made
// up ourselves (see toAssistantParts) never reach Gemini.
const toGeminiContents = (messages: readonly LlmInferenceMessage[]): GeminiContent[] => {
    const geminiCallIds = new Set<string>()
    return messages.map((message): GeminiContent => {
        if ('parts' in message) {
            // A model turn with tool calls goes back exactly as Gemini returned it,
            // so thought signatures, call ids and part order survive. Only a message
            // without providerState (not created by this provider) is rebuilt.
            if (message.providerState === undefined) {
                return {
                    role: 'model',
                    parts: message.parts.map((part) =>
                        part.type === 'text'
                            ? { text: part.text }
                            : {
                                  functionCall: {
                                      name: part.toolCall.name,
                                      args: part.toolCall.arguments,
                                  },
                              },
                    ),
                }
            }
            const parts = parseProviderState(message.providerState)
            for (const part of parts) {
                if (part.functionCall?.id !== undefined) geminiCallIds.add(part.functionCall.id)
            }
            return { role: 'model', parts }
        }
        if (message.role === 'tool') {
            // All results of one model turn go in one content, in call order.
            return {
                role: 'user',
                parts: message.results.map((result) => ({
                    functionResponse: {
                        name: result.name,
                        id: geminiCallIds.has(result.toolCallId) ? result.toolCallId : undefined,
                        response: result.output,
                    },
                })),
            }
        }
        return {
            role: message.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: message.content }],
        }
    })
}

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
    contents: toGeminiContents(request.messages),
    tools:
        request.tools === undefined || request.tools.length === 0
            ? undefined
            : [
                  {
                      functionDeclarations: request.tools.map((tool) => ({
                          name: tool.name,
                          description: tool.description,
                          parametersJsonSchema: tool.parameters,
                      })),
                  },
              ],
    toolConfig:
        request.tools === undefined ||
        request.tools.length === 0 ||
        request.toolChoice === undefined
            ? undefined
            : { functionCallingConfig: { mode: FUNCTION_CALLING_MODES[request.toolChoice] } },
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
    callerSignal: AbortSignal | undefined,
): Promise<unknown> => {
    // One signal covers the whole exchange: connecting, waiting and reading the body.
    // The caller's signal (e.g. an overall deadline) can end it earlier.
    const timeout = AbortSignal.timeout(GEMINI_TIMEOUT_MS)
    const signal = callerSignal === undefined ? timeout : AbortSignal.any([timeout, callerSignal])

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

// Text and function calls in their original order. Thought parts are the model's
// internal reasoning, not the answer, so they are left out (but kept in rawParts).
const toAssistantParts = (rawParts: readonly GeminiResponsePart[]): LlmAssistantPart[] => {
    let callNumber = 0
    return rawParts.flatMap((part): LlmAssistantPart[] => {
        if (part.thought === true) return []
        if (part.functionCall !== undefined) {
            callNumber += 1
            const { id, name, args } = part.functionCall
            // Gemini may leave out the id; ours only needs to be unique in this turn.
            return [
                {
                    type: 'tool_call',
                    toolCall: { id: id ?? `call_${callNumber}`, name, arguments: args ?? {} },
                },
            ]
        }
        return part.text === undefined || part.text === ''
            ? []
            : [{ type: 'text', text: part.text }]
    })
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

    const rawParts = candidate.content?.parts ?? []
    const parts = toAssistantParts(rawParts)
    const text = parts.map((part) => (part.type === 'text' ? part.text : '')).join('')

    // A turn with tool calls needs no text; one without them does.
    if (!parts.some((part) => part.type === 'tool_call')) {
        if (text.trim() === '') {
            throw new LlmError({ kind: 'empty', retryable: false, inference })
        }
        return { text, ...inference }
    }
    return {
        text,
        ...inference,
        toolCallMessage: { role: 'assistant', parts, providerState: rawParts },
    }
}

// ---- Factory ----

// The returned provider keeps apiKey and model in its closure; nothing else
// can read them.
export const createGeminiProvider = ({ apiKey, model }: GeminiProviderConfig): LlmProvider => {
    const url = `${GEMINI_API_URL}/${encodeURIComponent(model)}:generateContent`

    const generate = async (request: LlmRequest): Promise<LlmResponse> => {
        const data = await postToGemini(url, apiKey, toGeminiRequest(request), request.signal)
        return toLlmResponse(data, model)
    }

    return { generate }
}
