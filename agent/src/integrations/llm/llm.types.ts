// Provider-independent LLM contracts. Features depend on these types only,
// never on a specific provider such as Gemini.

export type LlmMessage = {
    role: 'user' | 'assistant'
    content: string
}

// Providers are stateless: every call receives the full ordered conversation
// (oldest first), and the caller owns and stores the history.
export type LlmRequest = {
    systemPrompt?: string
    messages: readonly LlmMessage[]
    temperature?: number
    maxOutputTokens?: number
}

export type LlmUsage = {
    inputTokens?: number
    outputTokens?: number
    totalTokens?: number
}

export type LlmResponse = {
    text: string
    model: string
    usage?: LlmUsage
}

export type LlmProvider = {
    generate: (request: LlmRequest) => Promise<LlmResponse>
}
