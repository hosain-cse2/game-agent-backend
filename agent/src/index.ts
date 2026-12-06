import { createApp } from './app'
import type { Env } from './config/env'
import { parseEnv } from './config/env'
import { createConversationStore } from './features/chat/conversation.store'
import { createGeminiProvider } from './integrations/llm/gemini/gemini.provider'

// Fail fast: refuse to start with invalid configuration.
const loadEnv = (): Env => {
    try {
        return parseEnv(process.env)
    } catch (error) {
        console.error(error instanceof Error ? error.message : error)
        process.exit(1)
    }
}

// Composition root: the only place that creates real dependencies and the
// only file that knows Gemini is the provider in use.
const env = loadEnv()
const llmProvider = createGeminiProvider({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL })
// One store for the whole process lifetime; lost on restart (in memory only).
const conversationStore = createConversationStore()
const app = createApp({ corsOrigin: env.CORS_ORIGIN, llmProvider, conversationStore })

app.listen(env.PORT, () => {
    console.log(`Server listening on port ${env.PORT}`)
})
