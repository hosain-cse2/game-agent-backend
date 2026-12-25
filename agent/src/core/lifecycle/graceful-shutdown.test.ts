import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createShutdown } from './graceful-shutdown'

// A fake HTTP server: close() finishes when `finish` is called, as when the
// last running request ends.
const setup = (timeoutMs = 1_000) => {
    const events: string[] = []
    let finish = () => {}
    const server = {
        close: (callback?: (error?: Error) => void) => {
            events.push('server.close')
            finish = () => callback?.()
            return server as never
        },
        closeAllConnections: () => {
            events.push('closeAllConnections')
            finish()
        },
    }
    const shutdown = createShutdown({
        server,
        cleanup: () => {
            events.push('cleanup')
            return Promise.resolve()
        },
        logger: { info: (message: unknown) => void events.push(String(message)) },
        timeoutMs,
    })
    return { shutdown, events, finish: () => finish() }
}

describe('createShutdown', () => {
    it('stops the server, waits for running requests, then cleans up', async () => {
        const { shutdown, events, finish } = setup()

        const done = shutdown('SIGTERM')
        assert.deepEqual(events, ['Shutting down', 'server.close'])
        finish()
        await done

        assert.deepEqual(events, ['Shutting down', 'server.close', 'cleanup', 'Shutdown complete'])
    })

    it('cuts off requests that run past the timeout', async () => {
        const { shutdown, events } = setup(20)

        await shutdown('SIGINT')

        assert.deepEqual(events, [
            'Shutting down',
            'server.close',
            'closeAllConnections',
            'cleanup',
            'Shutdown complete',
        ])
    })

    it('runs once, however often it is called', async () => {
        const { shutdown, events, finish } = setup()

        const first = shutdown('SIGINT')
        const second = shutdown('SIGINT')
        finish()
        await Promise.all([first, second])
        await shutdown('SIGTERM')

        assert.equal(first, second)
        assert.equal(events.filter((event) => event === 'cleanup').length, 1)
    })
})
