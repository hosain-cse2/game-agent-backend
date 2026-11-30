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

const envSchema = z.object({
    // Environment variables are always strings, so coerce "8000" to 8000.
    PORT: z.coerce.number().int().min(1).max(65535).default(8000),
    CORS_ORIGIN: originSchema,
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
