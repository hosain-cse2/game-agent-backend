import { createApp } from './app'
import type { Env } from './config/env'
import { parseEnv } from './config/env'

// Fail fast: refuse to start with invalid configuration.
const loadEnv = (): Env => {
    try {
        return parseEnv(process.env)
    } catch (error) {
        console.error(error instanceof Error ? error.message : error)
        process.exit(1)
    }
}

const env = loadEnv()
const app = createApp({ corsOrigin: env.CORS_ORIGIN })

app.listen(env.PORT, () => {
    console.log(`Server listening on port ${env.PORT}`)
})
