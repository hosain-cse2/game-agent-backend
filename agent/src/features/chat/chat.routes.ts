import { Router } from 'express'
import { createPostChat } from './chat.controller'
import type { ChatService } from './chat.service'

// Mounted at /api/chat in app.ts.
export const createChatRouter = (chat: ChatService): Router => {
    const router = Router()
    router.post('/', createPostChat(chat))
    return router
}
