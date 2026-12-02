// Provider-independent LLM contracts. Features depend on these types only,
// never on a specific provider such as Gemini.

export type LlmMessage = {
    role: 'user' | 'assistant'
    content: string
}

export type LlmRequest = {
    systemPrompt?: string
    messages: LlmMessage[]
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
