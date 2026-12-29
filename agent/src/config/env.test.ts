import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseEnv } from './env'

const ORIGIN = 'http://localhost:5173'
const API_KEY = 'test-api-key-do-not-leak'
const MODEL = 'gemini-3.5-flash-lite'

// The minimum valid environment; tests override one variable at a time.
const VALID = { CORS_ORIGIN: ORIGIN, GEMINI_API_KEY: API_KEY, GEMINI_MODEL: MODEL }

describe('parseEnv', () => {
    it('parses valid values and coerces PORT to a number', () => {
        assert.deepEqual(parseEnv({ ...VALID, PORT: '8080' }), {
            PORT: 8080,
            CORS_ORIGIN: ORIGIN,
            LOG_LEVEL: 'info',
            GEMINI_API_KEY: API_KEY,
            GEMINI_MODEL: MODEL,
        })
    })

    it('defaults PORT to 8000', () => {
        assert.equal(parseEnv(VALID).PORT, 8000)
    })

    for (const setting of ['GAME_MCP_SERVER_PATH', 'GAME_REVIEWS_MCP_SERVER_PATH'] as const) {
        it(`leaves the MCP server disabled unless ${setting} is set, and trims it`, () => {
            assert.equal(parseEnv(VALID)[setting], undefined)
            assert.equal(
                parseEnv({ ...VALID, [setting]: ' ../server/dist/index.js ' })[setting],
                '../server/dist/index.js',
            )
            assert.throws(() => parseEnv({ ...VALID, [setting]: '  ' }), new RegExp(setting))
        })
    }

    it('accepts one or both MCP server paths', () => {
        const games = { GAME_MCP_SERVER_PATH: 'games.js' }
        const reviews = { GAME_REVIEWS_MCP_SERVER_PATH: 'reviews.js' }
        assert.equal(parseEnv({ ...VALID, ...reviews }).GAME_MCP_SERVER_PATH, undefined)
        const both = parseEnv({ ...VALID, ...games, ...reviews })
        assert.equal(both.GAME_MCP_SERVER_PATH, 'games.js')
        assert.equal(both.GAME_REVIEWS_MCP_SERVER_PATH, 'reviews.js')
    })

    it('accepts LOG_LEVEL=debug and rejects unknown levels', () => {
        assert.equal(parseEnv({ ...VALID, LOG_LEVEL: 'debug' }).LOG_LEVEL, 'debug')
        assert.throws(() => parseEnv({ ...VALID, LOG_LEVEL: 'verbose' }), /LOG_LEVEL/)
    })

    it('accepts an https origin', () => {
        const origin = 'https://app.example.com'
        assert.equal(parseEnv({ ...VALID, CORS_ORIGIN: origin }).CORS_ORIGIN, origin)
    })

    for (const port of ['0', '65536', '-1', '80.5', 'abc', '']) {
        it(`rejects PORT=${JSON.stringify(port)}`, () => {
            assert.throws(() => parseEnv({ ...VALID, PORT: port }), /PORT/)
        })
    }

    it('requires CORS_ORIGIN', () => {
        assert.throws(() => parseEnv({ ...VALID, CORS_ORIGIN: undefined }), /CORS_ORIGIN/)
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
            assert.throws(() => parseEnv({ ...VALID, CORS_ORIGIN: origin }), /CORS_ORIGIN/)
        })
    }

    describe('Gemini settings', () => {
        it('requires GEMINI_API_KEY', () => {
            assert.throws(() => parseEnv({ ...VALID, GEMINI_API_KEY: undefined }), /GEMINI_API_KEY/)
        })

        for (const key of ['', '   ']) {
            it(`rejects GEMINI_API_KEY=${JSON.stringify(key)}`, () => {
                assert.throws(() => parseEnv({ ...VALID, GEMINI_API_KEY: key }), /GEMINI_API_KEY/)
            })
        }

        it('trims whitespace around GEMINI_API_KEY', () => {
            assert.equal(
                parseEnv({ ...VALID, GEMINI_API_KEY: `  ${API_KEY} ` }).GEMINI_API_KEY,
                API_KEY,
            )
        })

        it('requires GEMINI_MODEL', () => {
            assert.throws(() => parseEnv({ ...VALID, GEMINI_MODEL: undefined }), /GEMINI_MODEL/)
        })

        for (const model of [
            '',
            'models/gemini-3.5-flash-lite',
            '../secret',
            'gemini flash',
            'a?b',
        ]) {
            it(`rejects GEMINI_MODEL=${JSON.stringify(model)}`, () => {
                assert.throws(() => parseEnv({ ...VALID, GEMINI_MODEL: model }), /GEMINI_MODEL/)
            })
        }

        it('never includes the API key value in a validation error', () => {
            // The key is valid here; PORT and GEMINI_MODEL are not.
            assert.throws(
                () => parseEnv({ ...VALID, PORT: 'abc', GEMINI_MODEL: 'bad model' }),
                (error: unknown) => {
                    assert.ok(error instanceof Error)
                    assert.doesNotMatch(error.message, new RegExp(API_KEY))
                    return true
                },
            )
        })
    })
})
