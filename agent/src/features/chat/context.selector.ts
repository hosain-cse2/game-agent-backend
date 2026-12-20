import type {
    LlmInferenceMessage,
    LlmMessage,
    LlmOutputFormat,
    LlmToolDefinition,
} from '../../integrations/llm/llm.types'
import type { ContextConfig } from './context.config'
import { calculateEffectiveInputBudget } from './context.config'
import {
    estimateInferenceMessageTokens,
    estimateMessageTokens,
    estimateOutputFormatTokens,
    estimateTextTokens,
    estimateToolDefinitionsTokens,
} from './token.estimator'

export type ContextSelectionInput = {
    // The complete stored history: complete [user, assistant] turns, oldest first.
    readonly history: readonly LlmMessage[]
    // Sent separately by the provider, but counted against the same budget.
    readonly systemPrompt?: string
    readonly userMessage: LlmMessage
    // Pass the format the request will use, so its schema is reserved in the budget.
    readonly outputFormat?: LlmOutputFormat
    // The tools offered in this request; their definitions count against the budget.
    readonly tools?: readonly LlmToolDefinition[]
    // Messages that follow the current user message in this interaction: the
    // model's tool calls and their results. Mandatory, and always kept together.
    readonly continuation?: readonly LlmInferenceMessage[]
    readonly config: ContextConfig
}

export type SelectedContext = {
    readonly fits: true
    // Selected history (oldest first), the current user message, then the continuation.
    readonly messages: readonly LlmInferenceMessage[]
    // Including all mandatory context (see mandatoryTokens below).
    readonly estimatedInputTokens: number
    readonly includedTurns: number
    readonly excludedTurns: number
}

export type ContextSelection =
    | SelectedContext
    | {
          // The mandatory context alone exceeds the budget.
          readonly fits: false
          readonly estimatedMandatoryTokens: number
      }

// History is only ever saved as complete [user, assistant] turns. Anything else
// is a bug, so fail instead of sending a context that splits a turn.
const assertCompleteTurns = (history: readonly LlmMessage[]): void => {
    if (history.length % 2 !== 0) {
        throw new Error('Stored history is malformed: it does not consist of complete turns')
    }
    history.forEach((message, index) => {
        const expected = index % 2 === 0 ? 'user' : 'assistant'
        if (message.role !== expected) {
            throw new Error(`Stored history is malformed: message ${index} is not a ${expected}`)
        }
    })
}

// Guards the budget arithmetic against an estimate it can't compare reliably.
const checked = (tokens: number): number => {
    if (!Number.isSafeInteger(tokens) || tokens < 0) {
        throw new Error('Token estimation returned an invalid result')
    }
    return tokens
}

// Pure and deterministic. Keeps the newest complete turns that fit, contiguous:
// it stops at the first turn that doesn't fit and never skips it to include older
// ones, so the model never sees a gap in the conversation. Nothing is truncated,
// and the input is never modified.
export const selectContext = ({
    history,
    systemPrompt,
    userMessage,
    outputFormat,
    tools = [],
    continuation = [],
    config,
}: ContextSelectionInput): ContextSelection => {
    assertCompleteTurns(history)
    const effectiveInputBudget = calculateEffectiveInputBudget(config)

    // Mandatory context: everything except the history. Each part counted once.
    const mandatoryTokens =
        (systemPrompt === undefined ? 0 : checked(estimateTextTokens(systemPrompt, config))) +
        checked(estimateMessageTokens(userMessage, config)) +
        (outputFormat === undefined
            ? 0
            : checked(estimateOutputFormatTokens(outputFormat, config))) +
        checked(estimateToolDefinitionsTokens(tools, config)) +
        continuation.reduce(
            (sum, message) => sum + checked(estimateInferenceMessageTokens(message, config)),
            0,
        )
    if (mandatoryTokens > effectiveInputBudget) {
        return { fits: false, estimatedMandatoryTokens: mandatoryTokens }
    }

    // Walk back from the newest turn; `start` is the index of the oldest selected message.
    let usedTokens = mandatoryTokens
    let start = history.length
    while (start > 0) {
        const turnTokens =
            checked(estimateMessageTokens(history[start - 2], config)) +
            checked(estimateMessageTokens(history[start - 1], config))
        if (usedTokens + turnTokens > effectiveInputBudget) {
            break
        }
        usedTokens += turnTokens
        start -= 2
    }

    const totalTurns = history.length / 2
    const includedTurns = (history.length - start) / 2
    return {
        fits: true,
        messages: [...history.slice(start), userMessage, ...continuation],
        estimatedInputTokens: usedTokens,
        includedTurns,
        excludedTurns: totalTurns - includedTurns,
    }
}
