// Provider-independent LLM contracts. Features depend on these types only,
// never on a specific provider such as Gemini.

export type LlmMessage = {
    role: 'user' | 'assistant'
    content: string
}

// The form the answer should take. Plain JSON Schema, so neither this contract nor
// the providers depend on the library a caller uses to define its schemas.
export type LlmOutputFormat =
    | { readonly type: 'text' }
    | { readonly type: 'json'; readonly schema: Readonly<Record<string, unknown>> }

// Providers are stateless and remember nothing between calls: the caller stores the
// history and chooses which messages to send (oldest first, current message last).
export type LlmRequest = {
    systemPrompt?: string
    messages: readonly LlmMessage[]
    temperature?: number
    maxOutputTokens?: number
    // Defaults to free-form text. With 'json', LlmResponse.text is still the raw,
    // unvalidated text: use generateStructured() to get parsed, validated data.
    outputFormat?: LlmOutputFormat
}

// Token counts as reported by the provider for one inference. totalTokens is the
// provider's own total, which may exceed inputTokens + outputTokens (e.g. thinking tokens).
export type TokenUsage = {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly totalTokens: number
}

export type LlmResponse = {
    text: string
    model: string
    // Undefined when the provider reported no usable usage. Never guessed as zero.
    usage?: TokenUsage
}

export type LlmProvider = {
    generate: (request: LlmRequest) => Promise<LlmResponse>
}
