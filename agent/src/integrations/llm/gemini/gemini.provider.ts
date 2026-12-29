import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages'
import type { ToolDefinition } from '@langchain/core/language_models/base'
import type { BaseMessage } from '@langchain/core/messages'
import { ChatGoogle } from '@langchain/google/node'
import { z } from 'zod'
import { isRetryableStatus, LlmError } from '../llm.errors'
import type {
    LlmAssistantPart,
    LlmInferenceMessage,
    LlmProvider,
    LlmRequest,
    LlmResponse,
    LlmToolCallMessage,
    LlmToolDefinition,
    TokenUsage,
} from '../llm.types'
import { getToolCalls } from '../llm.types'

// LangChain's ChatGoogle talks to the Gemini API. It stays inside this file:
// callers only see the provider-independent types from llm.types.

// Below the frontend's 60s timeout, so the user gets our clean 504 message
// instead of the browser giving up first.
const GEMINI_TIMEOUT_MS = 45_000

export type GeminiProviderConfig = {
    apiKey: string
    model: string
}

// ---- Request mapping: provider-independent → LangChain messages ----

const toArguments = (value: unknown): Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value))
        : {}

// A model turn with tool calls goes back exactly as Gemini returned it (the
// AIMessage kept in providerState), so thought signatures, call ids and part
// order survive. Only a message without providerState (not created by this
// provider) is rebuilt.
const toAiMessage = (message: LlmToolCallMessage): AIMessage => {
    if (message.providerState === undefined) {
        return new AIMessage({
            // Gemini parts, in LangChain's Google content-block form.
            content: message.parts.map((part) =>
                part.type === 'text'
                    ? { type: 'text', text: part.text }
                    : {
                          type: 'functionCall',
                          functionCall: {
                              id: part.toolCall.id,
                              name: part.toolCall.name,
                              args: toArguments(part.toolCall.arguments),
                          },
                      },
            ),
            // Lets each ToolMessage find the call it answers.
            tool_calls: getToolCalls(message).map((call) => ({
                type: 'tool_call',
                id: call.id,
                name: call.name,
                args: toArguments(call.arguments),
            })),
        })
    }
    // Only this provider creates providerState, so invalid state is a bug, not bad input.
    if (!AIMessage.isInstance(message.providerState)) {
        throw new Error('The tool call message has invalid provider state')
    }
    return message.providerState
}

const toLangChainMessages = (message: LlmInferenceMessage): BaseMessage[] => {
    if ('parts' in message) return [toAiMessage(message)]
    if (message.role === 'tool') {
        // LangChain sends Gemini each result as { result: content }, echoing the
        // call id only if Gemini created it; adjacent results share one content.
        return message.results.map(
            (result) =>
                new ToolMessage({
                    tool_call_id: result.toolCallId,
                    name: result.name,
                    content: JSON.stringify(result.output),
                }),
        )
    }
    return [
        message.role === 'assistant'
            ? new AIMessage(message.content)
            : new HumanMessage(message.content),
    ]
}

const toMessages = (request: LlmRequest): BaseMessage[] => [
    ...(request.systemPrompt === undefined ? [] : [new SystemMessage(request.systemPrompt)]),
    ...request.messages.flatMap(toLangChainMessages),
]

const toCallOptions = (request: LlmRequest, signal: AbortSignal) => ({
    signal,
    temperature: request.temperature,
    maxOutputTokens: request.maxOutputTokens,
})

// A provider-independent definition in LangChain's generic (OpenAI-style) tool
// format. bindTools() turns it into a Gemini function declaration, reducing the
// JSON Schema to what Gemini's `parameters` accept: unsupported keywords are
// dropped, and a $ref or a union type makes the request fail (see README).
const toLangChainTool = (tool: LlmToolDefinition): ToolDefinition => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
})

// ---- Response mapping: LangChain AIMessage → provider-independent ----

const tokenCount = z.number().int().nonnegative()

const usageSchema = z.object({
    input_tokens: tokenCount,
    output_tokens: tokenCount,
    total_tokens: tokenCount,
    output_token_details: z.object({ reasoning: tokenCount.optional() }).optional(),
})

// What we read from the AIMessage. LangChain passes Gemini's values through
// unchecked, so they are validated like any other external data.
const answerSchema = z.object({
    // Standard blocks: the answer is in 'text' blocks; thoughts are 'reasoning' blocks.
    contentBlocks: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
    tool_calls: z.array(
        z.object({ id: z.string().min(1), name: z.string().min(1), args: z.unknown() }),
    ),
    finishReason: z.string().optional(),
    model: z.string().optional(),
})

// Usage is observational, so it never rejects a valid answer: anything invalid
// becomes unknown (undefined). LangChain reports a missing usageMetadata as zeros,
// and a real inference always uses tokens, so a zero total also means unknown.
// outputTokens excludes thinking tokens (Gemini's candidatesTokenCount), while
// totalTokens is Gemini's own total, which includes them.
const toUsage = (metadata: unknown): TokenUsage | undefined => {
    const result = usageSchema.safeParse(metadata)
    if (!result.success || result.data.total_tokens === 0) return undefined
    const { input_tokens, output_tokens, total_tokens, output_token_details } = result.data
    return {
        inputTokens: input_tokens,
        outputTokens: output_tokens - (output_token_details?.reasoning ?? 0),
        totalTokens: total_tokens,
    }
}

const toLlmResponse = (message: AIMessage, configuredModel: string): LlmResponse => {
    const result = answerSchema.safeParse({
        contentBlocks: message.contentBlocks,
        tool_calls: message.tool_calls ?? [],
        // Gemini's raw finishReason (STOP, MAX_TOKENS, ...) and modelVersion.
        finishReason: message.response_metadata.finish_reason,
        model: message.response_metadata.model,
    })
    if (!result.success) {
        throw new LlmError({ kind: 'invalid_response', retryable: false })
    }
    const { contentBlocks, tool_calls, finishReason, model } = result.data

    // Also attached to the rejections below: those tokens were consumed too.
    const inference = {
        model: model ?? configuredModel,
        usage: toUsage(message.usage_metadata),
    }

    // Anything other than STOP (MAX_TOKENS, SAFETY, ...) means the answer is not
    // a complete, normal answer, so it is rejected rather than shown truncated.
    if (finishReason !== 'STOP') {
        throw new LlmError({
            kind: 'incomplete',
            retryable: false,
            reason: finishReason,
            inference,
        })
    }

    const textParts = contentBlocks.flatMap((block) =>
        block.type === 'text' && block.text !== undefined && block.text !== ''
            ? [{ type: 'text' as const, text: block.text }]
            : [],
    )
    const text = textParts.map((part) => part.text).join('')

    // A turn with tool calls needs no text; one without them does.
    if (tool_calls.length === 0) {
        if (text.trim() === '') {
            throw new LlmError({ kind: 'empty', retryable: false, inference })
        }
        return { text, ...inference }
    }
    // Gemini may leave out a call's id; LangChain then makes one up (lc-tool-call-…)
    // and never sends it back to Gemini.
    const toolCallParts = tool_calls.map((call): LlmAssistantPart => ({
        type: 'tool_call',
        toolCall: { id: call.id, name: call.name, arguments: call.args },
    }))
    return {
        text,
        ...inference,
        toolCallMessage: {
            role: 'assistant',
            parts: [...textParts, ...toolCallParts],
            providerState: message,
        },
    }
}

// ---- Errors: whatever LangChain or fetch threw → LlmError ----

const isTimeout = (value: unknown): boolean =>
    value instanceof DOMException && value.name === 'TimeoutError'

// LangChain's Google error classes are not exported, so they are recognized by
// their public fields. Their messages may quote the provider's error body, so
// only the status or reason code is kept, never the original error.
const toLlmError = (error: unknown, signal: AbortSignal): unknown => {
    if (error instanceof LlmError) return error
    // Aborted by our timeout or the caller's deadline: the signal says why,
    // whatever error LangChain raised as a result.
    if (signal.aborted || isTimeout(error)) {
        const reason: unknown = signal.aborted ? signal.reason : error
        return new LlmError({ kind: isTimeout(reason) ? 'timeout' : 'network', retryable: true })
    }
    if (typeof error !== 'object' || error === null) return error
    // RequestError: Gemini answered with a non-2xx status.
    if ('statusCode' in error && typeof error.statusCode === 'number') {
        const status = error.statusCode
        return new LlmError({ kind: 'http', status, retryable: isRetryableStatus(status) })
    }
    // PromptBlockedError: the prompt itself was blocked, so there are no candidates.
    if ('blockReason' in error && typeof error.blockReason === 'string') {
        return new LlmError({ kind: 'incomplete', retryable: false, reason: error.blockReason })
    }
    if (error instanceof Error && error.name === 'NoCandidatesError') {
        return new LlmError({ kind: 'incomplete', retryable: false })
    }
    // fetch() and body reading reject with a TypeError that has a cause (e.g.
    // ECONNRESET) when the connection fails or drops.
    if (error instanceof TypeError && error.cause !== undefined) {
        return new LlmError({ kind: 'network', retryable: true })
    }
    // The body was not JSON (SyntaxError), or LangChain could not read Gemini's
    // answer (a TypeError without a cause, e.g. a finishReason that is not a string).
    if (error instanceof SyntaxError || error instanceof TypeError) {
        return new LlmError({ kind: 'invalid_response', retryable: false })
    }
    // Anything else is a bug, not a provider failure.
    return error
}

// ---- Factory ----

// The returned provider keeps apiKey and model in its closure; nothing else
// can read them.
export const createGeminiProvider = ({ apiKey, model }: GeminiProviderConfig): LlmProvider => {
    const chatModel = new ChatGoogle({
        model,
        apiKey,
        // LangChain retries up to 6 times by default. Retrying is the caller's
        // decision: hidden retries would break the agent's inference limit,
        // deadline and token accounting.
        maxRetries: 0,
        // One request, one complete response.
        streaming: false,
    })

    // Without tools, the request is exactly as before tool calling.
    const withTools = (request: LlmRequest) =>
        request.tools === undefined || request.tools.length === 0
            ? chatModel
            : chatModel.bindTools(request.tools.map(toLangChainTool), {
                  tool_choice: request.toolChoice,
              })

    const generate = async (request: LlmRequest): Promise<LlmResponse> => {
        // One signal covers the whole exchange: connecting, waiting and reading the body.
        // The caller's signal (e.g. an overall deadline) can end it earlier.
        const timeout = AbortSignal.timeout(GEMINI_TIMEOUT_MS)
        const signal =
            request.signal === undefined ? timeout : AbortSignal.any([timeout, request.signal])

        // Outside the try: a failure here is our bug, never a provider error.
        const messages = toMessages(request)
        let message: AIMessage
        try {
            // LangChain does not check the signal before sending, so a deadline
            // that has already passed never reaches Gemini.
            signal.throwIfAborted()
            message = await withTools(request).invoke(messages, toCallOptions(request, signal))
        } catch (error) {
            throw toLlmError(error, signal)
        }
        return toLlmResponse(message, model)
    }

    return { generate }
}
