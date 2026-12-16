// Provider-independent LLM contracts. Features depend on these types only,
// never on a specific provider such as Gemini.

export type LlmMessage = {
    role: 'user' | 'assistant'
    content: string
}

// Providers are stateless and remember nothing between calls: the caller stores the
// history and chooses which messages to send (oldest first, current message last).
export type LlmRequest = {
    systemPrompt?: string
    messages: readonly LlmMessage[]
    temperature?: number
    maxOutputTokens?: number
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
