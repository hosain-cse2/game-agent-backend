import type { LlmResponse } from './llm.types'

// Why an LLM call failed. Providers convert every failure into one of these,
// so callers never see provider-specific errors, raw responses or ZodErrors.
export type LlmErrorKind =
    | 'timeout' // no complete response within the time limit
    | 'network' // connection failed or dropped
    | 'http' // provider answered with a non-2xx status
    | 'invalid_response' // body was not JSON or did not match the expected schema
    | 'incomplete' // generation did not finish normally (e.g. MAX_TOKENS, SAFETY)
    | 'empty' // generation finished but contained no text
    // Structured output only, raised by generateStructured() after a successful call:
    | 'invalid_json' // the answer was not valid JSON
    | 'schema_mismatch' // the answer was JSON but did not match the caller's schema
    // Agent loop only: the tool calls and results so far no longer fit the input budget.
    | 'context_limit'

// Metadata of an inference whose answer was rejected, so its token usage isn't lost.
type InferenceMetadata = Pick<LlmResponse, 'model' | 'usage'>

type LlmErrorOptions = {
    kind: LlmErrorKind
    // A basic classification: retrying might help. Not a guarantee.
    retryable: boolean
    // Upstream HTTP status, for kind 'http'.
    status?: number
    // Provider reason code such as MAX_TOKENS. Kept only if it looks like an
    // enum value, so free-form provider text can never end up in logs.
    reason?: string
    // Set when the provider answered but the answer was rejected ('incomplete',
    // 'empty', 'invalid_json', 'schema_mismatch'). Its usage may still be undefined.
    inference?: InferenceMetadata
}

const REASON_PATTERN = /^[A-Z0-9_]{1,64}$/

// HTTP statuses where a later retry may succeed: rate limiting and server errors.
const RETRYABLE_HTTP_STATUSES: readonly number[] = [429, 500, 502, 503, 504]

export const isRetryableStatus = (status: number): boolean =>
    RETRYABLE_HTTP_STATUSES.includes(status)

// A class, because callers need `instanceof` to recognize it.
// It carries only sanitized diagnostics: never prompts, API keys,
// raw provider messages or response bodies.
export class LlmError extends Error {
    readonly kind: LlmErrorKind
    readonly retryable: boolean
    readonly status?: number
    readonly reason?: string
    readonly inference?: InferenceMetadata

    constructor({ kind, retryable, status, reason, inference }: LlmErrorOptions) {
        const safeReason = reason !== undefined && REASON_PATTERN.test(reason) ? reason : undefined
        const statusText = status === undefined ? '' : ` (HTTP ${status})`
        const reasonText = safeReason === undefined ? '' : ` (${safeReason})`
        super(`LLM request failed: ${kind}${statusText}${reasonText}`)

        this.name = 'LlmError'
        this.kind = kind
        this.retryable = retryable
        this.status = status
        this.reason = safeReason
        this.inference = inference
    }
}
