import type { TokenUsage } from '../../integrations/llm/llm.types'

// Cumulative token usage reported for the saved turns of one conversation.
// Observational only: failed calls are not counted, so this is not billing data.
export type ConversationUsage = TokenUsage & {
    // Saved turns whose usage the provider reported (included in the token counts).
    readonly reportedTurns: number
    // Saved turns without usable usage. When > 0, the token counts are incomplete.
    readonly unreportedTurns: number
}

export const EMPTY_CONVERSATION_USAGE: ConversationUsage = Object.freeze({
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    reportedTurns: 0,
    unreportedTurns: 0,
})

// Pure: returns a new frozen total. Unknown usage is counted as an unreported
// turn, never as zero tokens. Each count is added independently; the total is
// the provider's own, not inputTokens + outputTokens.
export const addTurnUsage = (
    current: ConversationUsage,
    turn: TokenUsage | undefined,
): ConversationUsage =>
    Object.freeze(
        turn === undefined
            ? { ...current, unreportedTurns: current.unreportedTurns + 1 }
            : {
                  inputTokens: current.inputTokens + turn.inputTokens,
                  outputTokens: current.outputTokens + turn.outputTokens,
                  totalTokens: current.totalTokens + turn.totalTokens,
                  reportedTurns: current.reportedTurns + 1,
                  unreportedTurns: current.unreportedTurns,
              },
    )

// Usage of one user interaction that needed several inferences. Unknown if any of
// them reported no usage: a partial sum is never presented as complete.
export const combineUsage = (
    usages: readonly (TokenUsage | undefined)[],
): TokenUsage | undefined => {
    let total: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    for (const usage of usages) {
        if (usage === undefined) return undefined
        total = {
            inputTokens: total.inputTokens + usage.inputTokens,
            outputTokens: total.outputTokens + usage.outputTokens,
            totalTokens: total.totalTokens + usage.totalTokens,
        }
    }
    return total
}
