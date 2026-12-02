import { randomUUID } from 'node:crypto'
import type { LlmProvider, LlmRequest } from '../../integrations/llm/llm.types'
import type { ChatMessage } from './chat.types'

export const SYSTEM_PROMPT =
    'You are GameAgent, a video game assistant. Keep your answers under 60 words. Only recommend games relevant to the user request.'

export const TEMPERATURE = 1
export const MAX_OUTPUT_TOKENS = 1024

// Depends on the LlmProvider type, not on Gemini: any provider can be passed in.
// Sends only the current message; conversation history is out of scope for now.
export const generateReply = async (llm: LlmProvider, message: string): Promise<ChatMessage> => {
    const request: LlmRequest = {
        systemPrompt: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: message }],
        temperature: TEMPERATURE,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
    }

    const response = await llm.generate(request)

    return {
        id: randomUUID(),
        role: 'assistant',
        // Models often end with a newline; the chat UI doesn't need it.
        content: response.text.trim(),
        createdAt: new Date().toISOString(),
    }
}
