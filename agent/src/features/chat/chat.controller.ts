import type { Request, Response } from 'express'
import { chatRequestSchema } from './chat.schema'
import type { ChatService } from './chat.service'
import type { ChatResponse } from './chat.types'

type ChatHandler = (req: Request, res: Response<ChatResponse>) => Promise<void>

// Returns the POST /api/chat handler with the service kept in its closure,
// because Express handlers can't take extra arguments.
export const createPostChat =
    (chat: ChatService): ChatHandler =>
    async (req, res) => {
        // Validate first: invalid requests never reach the LLM.
        // parse() throws a ZodError → 400 via the central error handler.
        const request = chatRequestSchema.parse(req.body)

        // Express 5 forwards a rejected promise (LlmError, HttpError) to the error handler.
        res.json(await chat.sendMessage(request))
    }
