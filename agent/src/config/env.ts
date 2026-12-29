import { z } from 'zod'

// An origin is scheme + host + optional port, e.g. http://localhost:5173.
// Browsers send exactly this in the Origin header, so anything extra (a path,
// query, fragment or trailing slash) would never match and CORS would fail.
const originSchema = z
    .url({ protocol: /^https?$/ })
    .refine(
        (value) => new URL(value).origin === value,
        'Must be an origin like http://localhost:5173: no path, query, fragment or trailing slash',
    )

const mcpServerPathSchema = z
    .string()
    .trim()
    .min(1, 'Must not be empty; unset it to disable this MCP server')
    .optional()

const envSchema = z.object({
    // Environment variables are always strings, so coerce "8000" to 8000.
    PORT: z.coerce.number().int().min(1).max(65535).default(8000),
    CORS_ORIGIN: originSchema,

    // "debug" also logs tool arguments and results, which can contain user data.
    LOG_LEVEL: z.enum(['info', 'debug']).default('info'),

    // Entry files (dist/index.js) of the MCP servers. Each one is optional: an
    // unset path disables that server; with neither, MCP is disabled.
    GAME_MCP_SERVER_PATH: mcpServerPathSchema,
    GAME_REVIEWS_MCP_SERVER_PATH: mcpServerPathSchema,

    // Secret. Error messages below never include the value itself.
    GEMINI_API_KEY: z.string('Required').trim().min(1, 'Required'),

    // Inserted into the request URL path, so only model-ID characters are allowed.
    GEMINI_MODEL: z
        .string('Required')
        .regex(
            /^[A-Za-z0-9._-]+$/,
            'Must be a Gemini model ID like gemini-3.5-flash-lite: letters, digits, ".", "_" and "-" only',
        ),
})

export type Env = z.infer<typeof envSchema>

// Throws a readable error listing every invalid variable.
export const parseEnv = (source: NodeJS.ProcessEnv): Env => {
    const result = envSchema.safeParse(source)
    if (!result.success) {
        throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`)
    }
    return result.data
}
