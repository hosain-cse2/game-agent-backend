import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseEnv } from './env'

const ORIGIN = 'http://localhost:5173'

describe('parseEnv', () => {
    it('parses valid values and coerces PORT to a number', () => {
        assert.deepEqual(parseEnv({ PORT: '8080', CORS_ORIGIN: ORIGIN }), {
            PORT: 8080,
            CORS_ORIGIN: ORIGIN,
        })
    })

    it('defaults PORT to 8000', () => {
        assert.equal(parseEnv({ CORS_ORIGIN: ORIGIN }).PORT, 8000)
    })

    it('accepts an https origin', () => {
        const origin = 'https://app.example.com'
        assert.equal(parseEnv({ CORS_ORIGIN: origin }).CORS_ORIGIN, origin)
    })

    for (const port of ['0', '65536', '-1', '80.5', 'abc', '']) {
        it(`rejects PORT=${JSON.stringify(port)}`, () => {
            assert.throws(() => parseEnv({ PORT: port, CORS_ORIGIN: ORIGIN }), /PORT/)
        })
    }

    it('requires CORS_ORIGIN', () => {
        assert.throws(() => parseEnv({}), /CORS_ORIGIN/)
    })

    for (const origin of [
        'localhost:5173',
        'ftp://localhost:5173',
        'http://localhost:5173/',
        'http://localhost:5173/app',
        'http://localhost:5173?x=1',
        'http://localhost:5173#top',
    ]) {
        it(`rejects CORS_ORIGIN=${origin}`, () => {
            assert.throws(() => parseEnv({ CORS_ORIGIN: origin }), /CORS_ORIGIN/)
        })
    }
})
