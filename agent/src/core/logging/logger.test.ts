import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { stripVTControlCharacters } from 'node:util'
import { createLogger } from './logger'

const setup = (level: 'info' | 'debug') => {
    const lines: unknown[][] = []
    const record = (...args: unknown[]) => void lines.push(args)
    return { logger: createLogger(level, { info: record, debug: record }), lines }
}

describe('createLogger', () => {
    it('has no debug logging at info level', () => {
        const { logger, lines } = setup('info')
        logger.info('Usage', { total: 1 })
        logger.debug?.('Tool call', { name: 'calculate' })
        assert.equal(lines.length, 1)
        assert.equal(lines[0][0], 'Usage')
        assert.equal(stripVTControlCharacters(String(lines[0][1])), '{ total: 1 }')
    })

    it('prints nested values of info entries in full', () => {
        const { logger, lines } = setup('info')
        logger.info('Usage', { agent: { perInference: [{ usage: { inputTokens: 5 } }] } })
        const printed = stripVTControlCharacters(String(lines[0][1]))
        assert.match(printed, /inputTokens: 5/)
        assert.doesNotMatch(printed, /\[Object\]/)
    })

    it('prints complete nested values as JSON at debug level', () => {
        const { logger, lines } = setup('debug')
        logger.debug?.('Tool call', { a: { b: { c: { d: [1, 2] } } } })
        assert.deepEqual(lines, [['Tool call', '{"a":{"b":{"c":{"d":[1,2]}}}}']])
    })

    it('redacts fields with sensitive names at any depth, and nothing else', () => {
        const { logger, lines } = setup('debug')
        logger.debug?.('Tool call', {
            arguments: { apiKey: 'k1', nested: [{ password: 'k2', access_token: 'k3' }] },
            result: { inputTokens: 5, title: 'Hades' },
        })
        const printed = String(lines[0][1])
        assert.doesNotMatch(printed, /k1|k2|k3/)
        assert.match(printed, /"inputTokens":5,"title":"Hades"/)
    })
})
