import { inspect } from 'node:util'

export type LogLevel = 'info' | 'debug'

// The subset of console the app needs, so tests can pass a fake. Without a
// debug method, debug logging is off.
export type Logger = Pick<Console, 'info'> & {
    debug?: (message: string, details: Readonly<Record<string, unknown>>) => void
}

const SENSITIVE_KEY =
    /api[-_]?key|password|secret|credential|authorization|private[-_]?key|(^|access[-_]?|refresh[-_]?|auth[-_]?)token$/i

const redact = (key: string, value: unknown): unknown =>
    SENSITIVE_KEY.test(key) ? '[redacted]' : value

// console alone shortens deeply nested values to [Object], e.g. the agent's
// perInference metrics.
const printInFull = (value: unknown): unknown =>
    typeof value === 'object' && value !== null
        ? inspect(value, { depth: null, colors: process.stdout.isTTY })
        : value

// Debug entries can contain user data (tool arguments and results), so they are
// off unless asked for. They are printed as one line of JSON. Redaction only looks at field names; it
// can't recognize a secret inside ordinary text.
export const createLogger = (
    level: LogLevel,
    output: Pick<Console, 'info' | 'debug'> = console,
): Logger => ({
    info: (...args: unknown[]) => {
        output.info(...args.map(printInFull))
    },
    ...(level === 'debug' && {
        debug: (message: string, details: Readonly<Record<string, unknown>>) => {
            output.debug(message, JSON.stringify(details, redact))
        },
    }),
})
