import type { Server } from 'node:http'
import type { Logger } from '../logging/logger'

// How long requests that are still running may take before they are cut off.
export const SHUTDOWN_TIMEOUT_MS = 10_000

type ShutdownOptions = {
    server: Pick<Server, 'close' | 'closeAllConnections'>
    // Closes everything else, e.g. the MCP connection. Runs after the server stops.
    cleanup: () => Promise<void>
    logger: Logger
    timeoutMs?: number
}

// Stops accepting requests, lets running ones finish for up to timeoutMs, then
// cuts the rest off and runs cleanup. Repeated calls (a second Ctrl+C) return
// the same promise, so cleanup runs once.
export const createShutdown = ({
    server,
    cleanup,
    logger,
    timeoutMs = SHUTDOWN_TIMEOUT_MS,
}: ShutdownOptions): ((signal: string) => Promise<void>) => {
    let shuttingDown: Promise<void> | undefined

    const closeServer = (): Promise<void> =>
        new Promise((resolve) => {
            const forceCloseTimer = setTimeout(() => server.closeAllConnections(), timeoutMs)
            server.close(() => {
                clearTimeout(forceCloseTimer)
                resolve()
            })
        })

    return (signal) =>
        (shuttingDown ??= (async () => {
            logger.info('Shutting down', { signal })
            await closeServer()
            try {
                await cleanup()
            } catch (error) {
                console.error('Cleanup failed during shutdown:', error)
            }
            logger.info('Shutdown complete')
        })())
}
