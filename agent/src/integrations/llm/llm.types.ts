// Provider-independent LLM contracts. Features depend on these types only,
// never on a specific provider such as Gemini.

// A stored chat message: plain text only.
export type LlmMessage = {
    role: 'user' | 'assistant'
    content: string
}

// Any value that survives JSON.stringify unchanged.
export type JsonValue =
    string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue }

// For values typed only at runtime, e.g. a tool's result. Rejects NaN and Infinity,
// which JSON.stringify would turn into null, and class instances such as a Date,
// which it would change.
export const isJsonValue = (value: unknown): value is JsonValue => {
    if (value === null || ['string', 'boolean'].includes(typeof value)) return true
    if (typeof value === 'number') return Number.isFinite(value)
    if (Array.isArray(value)) return value.every(isJsonValue)
    if (typeof value !== 'object') return false
    const prototype: unknown = Object.getPrototypeOf(value)
    return (
        (prototype === Object.prototype || prototype === null) &&
        Object.values(value).every(isJsonValue)
    )
}

// Plain JSON Schema, so neither these contracts nor the providers depend on the
// library a caller uses to define its schemas.
export type JsonSchema = Readonly<Record<string, unknown>>

// ---- Tool calling ----

// A tool the model may ask the application to run. The provider never runs it.
export type LlmToolDefinition = {
    readonly name: string
    readonly description: string
    // JSON Schema of an object whose properties are the tool's arguments.
    readonly parameters: JsonSchema
}

// 'auto': the model decides; 'required': it must call a tool; 'none': it must not.
export type LlmToolChoice = 'auto' | 'required' | 'none'

// A tool call requested by the model. `arguments` is model output: untrusted
// and unvalidated until the tool's own schema checks it.
export type LlmToolCall = {
    // Unique within one response; links the call to its result.
    readonly id: string
    readonly name: string
    readonly arguments: unknown
}

export type LlmAssistantPart =
    | { readonly type: 'text'; readonly text: string }
    | { readonly type: 'tool_call'; readonly toolCall: LlmToolCall }

// The model's turn when it asked for tools: its text and tool calls, in order.
// Exists only within one interaction; never stored in the conversation.
export type LlmToolCallMessage = {
    readonly role: 'assistant'
    readonly parts: readonly LlmAssistantPart[]
    // Opaque data that the provider which created this message needs to continue
    // (e.g. Gemini's thought signatures). Pass it back unchanged; never read it.
    readonly providerState?: unknown
}

// What a tool returned, sent back to the model. Errors are data for the model,
// so they contain only messages written for it, never internal details.
export type LlmToolOutput =
    | { readonly result: JsonValue }
    | {
          readonly error: {
              // 'tool_call_limit': not executed, because it would exceed the call limit.
              readonly code:
                  'unknown_tool' | 'invalid_arguments' | 'execution_failed' | 'tool_call_limit'
              readonly message: string
          }
      }

export type LlmToolResult = {
    // The id of the LlmToolCall this answers.
    readonly toolCallId: string
    readonly name: string
    readonly output: LlmToolOutput
}

// The results of every call in the preceding LlmToolCallMessage, in call order.
export type LlmToolResultMessage = {
    readonly role: 'tool'
    readonly results: readonly LlmToolResult[]
}

// Anything that can be sent in one request.
export type LlmInferenceMessage = LlmMessage | LlmToolCallMessage | LlmToolResultMessage

export const getToolCalls = (message: LlmToolCallMessage): LlmToolCall[] =>
    message.parts.flatMap((part) => (part.type === 'tool_call' ? [part.toolCall] : []))

// Providers are stateless and remember nothing between calls: the caller stores the
// history and chooses which messages to send (oldest first, current message last).
export type LlmRequest = {
    systemPrompt?: string
    messages: readonly LlmInferenceMessage[]
    temperature?: number
    maxOutputTokens?: number
    // No tools are offered when omitted or empty.
    tools?: readonly LlmToolDefinition[]
    // Defaults to the provider's default ('auto' for Gemini). Ignored without tools.
    toolChoice?: LlmToolChoice
    // Ends the request early, e.g. at an overall deadline. Providers combine it with
    // their own timeout; an AbortSignal.timeout() abort becomes a 'timeout' LlmError.
    signal?: AbortSignal
}

// Token counts as reported by the provider for one inference. totalTokens is the
// provider's own total, which may exceed inputTokens + outputTokens (e.g. thinking tokens).
export type TokenUsage = {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly totalTokens: number
}

export type LlmResponse = {
    // The answer text. May be empty only when toolCallMessage is present.
    text: string
    model: string
    // Undefined when the provider reported no usable usage. Never guessed as zero.
    usage?: TokenUsage
    // Present when the model asked for at least one tool call. Send it back,
    // followed by the results, to get the final answer.
    toolCallMessage?: LlmToolCallMessage
}

export type LlmProvider = {
    generate: (request: LlmRequest) => Promise<LlmResponse>
}
