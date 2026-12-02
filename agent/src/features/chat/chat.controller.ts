import type { Request, Response } from 'express'
import type { LlmProvider } from '../../integrations/llm/llm.types'
import { chatRequestSchema } from './chat.schema'
import { generateReply } from './chat.service'
import type { ChatResponse } from './chat.types'

type ChatHandler = (req: Request, res: Response<ChatResponse>) => Promise<void>

// Returns the POST /api/chat handler with the provider kept in its closure,
// because Express handlers can't take extra arguments.
export const createPostChat =
    (llm: LlmProvider): ChatHandler =>
    async (req, res) => {
        // Validate first: invalid requests never reach the LLM.
        // parse() throws a ZodError → 400 via the central error handler.
        const { message } = chatRequestSchema.parse(req.body)

        // Express 5 forwards a rejected promise (e.g. an LlmError) to the error handler.
        const reply = await generateReply(llm, message)
        res.json({ message: reply })
    }
