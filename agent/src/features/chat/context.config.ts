import { z } from 'zod'

// Settings for choosing how much history is sent to the LLM with each request.
// Experimental defaults: not measured against the model's real tokenizer yet.
export type ContextConfig = {
    // Application limit on estimated input tokens per inference. Far below the
    // model's own input limit, and separate from the output limit.
    readonly inputTokenBudget: number
    // Estimation ratio: characters (UTF-16 code units) per estimated token.
    readonly charactersPerToken: number
    // Estimated tokens added once per message (and once for the system prompt).
    readonly messageOverheadTokens: number
    // Fraction of the budget held back for estimation error, in [0, 1).
    readonly safetyMargin: number
}

export const DEFAULT_CONTEXT_CONFIG: ContextConfig = Object.freeze({
    inputTokenBudget: 8192,
    charactersPerToken: 3,
    messageOverheadTokens: 4,
    safetyMargin: 0.1,
})

// The limit selection actually enforces: the budget minus the safety margin.
// The default is Math.floor(8192 * 0.9) = 7372 estimated tokens.
export const calculateEffectiveInputBudget = (config: ContextConfig): number =>
    Math.floor(config.inputTokenBudget * (1 - config.safetyMargin))

// z.number() rejects NaN and Infinity; z.int() accepts safe integers only.
const contextConfigSchema = z
    .object({
        inputTokenBudget: z.int().positive(),
        charactersPerToken: z.number().positive(),
        messageOverheadTokens: z.int().nonnegative(),
        safetyMargin: z.number().min(0).lt(1),
    })
    .refine((config) => calculateEffectiveInputBudget(config) > 0, {
        message: 'The effective input budget (after the safety margin) must be positive',
        path: ['safetyMargin'],
    })

// Throws a readable error listing every invalid setting. Called when the app is
// built, so an invalid configuration stops the server from starting.
export const parseContextConfig = (input: unknown): ContextConfig => {
    const result = contextConfigSchema.safeParse(input)
    if (!result.success) {
        throw new Error(`Invalid context configuration:\n${z.prettifyError(result.error)}`)
    }
    return Object.freeze(result.data)
}
