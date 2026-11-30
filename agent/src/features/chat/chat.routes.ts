import { Router } from 'express'
import { postChat } from './chat.controller'

// Mounted at /api/chat in app.ts.
export const chatRouter = Router()

chatRouter.post('/', postChat)
