import { Router } from 'express'
import type { LlmProvider } from '../../integrations/llm/llm.types'
import { createPostChat } from './chat.controller'

// Mounted at /api/chat in app.ts.
export const createChatRouter = (llm: LlmProvider): Router => {
    const router = Router()
    router.post('/', createPostChat(llm))
    return router
}
