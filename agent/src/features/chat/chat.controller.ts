import type { Request, Response } from 'express'
import { chatRequestSchema } from './chat.schema'
import { createReply } from './chat.service'
import type { ChatResponse } from './chat.types'

// parse() throws a ZodError on invalid input. Express passes thrown errors
// (and, in Express 5, rejected promises) to the central error handler.
export const postChat = (req: Request, res: Response<ChatResponse>): void => {
    const { message } = chatRequestSchema.parse(req.body)
    res.json({ message: createReply(message) })
}
