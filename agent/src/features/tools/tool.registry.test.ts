import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { z } from 'zod'
import type { Tool } from './tool.registry'
import { createToolRegistry } from './tool.registry'

const echoSchema = z.object({ text: z.string().describe('What to repeat') })
const echoTool: Tool<typeof echoSchema> = {
    name: 'echo',
    description: 'Repeats the text.',
    inputSchema: echoSchema,
    execute: ({ text }) => text,
}

describe('createToolRegistry', () => {
    it('registers a tool and finds it by name', () => {
        const registry = createToolRegistry()
        registry.register(echoTool)

        assert.equal(registry.get('echo')?.definition.name, 'echo')
        assert.equal(registry.get('missing'), undefined)
    })

    it('rejects a duplicate name', () => {
        const registry = createToolRegistry()
        registry.register(echoTool)
        assert.throws(
            () => registry.register(echoTool),
            /A tool named "echo" is already registered/,
        )
    })

    it('rejects names that providers would not accept', () => {
        const registry = createToolRegistry()
        for (const name of ['', 'has space', 'dot.name', 'x'.repeat(65)]) {
            assert.throws(() => registry.register({ ...echoTool, name }), /Invalid tool name/)
        }
    })

    it('generates definitions from the Zod input schema, without $schema', () => {
        const registry = createToolRegistry()
        registry.register(echoTool)
        registry.register({
            name: 'repeat',
            description: 'Repeats the text n times.',
            inputSchema: z.object({ text: z.string(), times: z.int().default(1) }),
            execute: ({ text, times }) => text.repeat(times),
        })

        assert.deepEqual(registry.definitions(), [
            {
                name: 'echo',
                description: 'Repeats the text.',
                parameters: {
                    type: 'object',
                    properties: { text: { type: 'string', description: 'What to repeat' } },
                    required: ['text'],
                },
            },
            {
                name: 'repeat',
                description: 'Repeats the text n times.',
                parameters: {
                    type: 'object',
                    properties: {
                        text: { type: 'string' },
                        // Input side: the model may leave out what has a default.
                        times: {
                            type: 'integer',
                            default: 1,
                            minimum: -9007199254740991,
                            maximum: 9007199254740991,
                        },
                    },
                    required: ['text'],
                },
            },
        ])
    })

    it('rejects input schemas that are not objects or cannot be converted', () => {
        const registry = createToolRegistry()
        assert.throws(
            () =>
                registry.register({
                    ...echoTool,
                    inputSchema: z.string(),
                    execute: (text) => text,
                }),
            /must be an object/,
        )
        assert.throws(
            () =>
                registry.register({
                    ...echoTool,
                    inputSchema: z.object({ at: z.date() }),
                    execute: () => null,
                }),
            /cannot be converted to JSON Schema/,
        )
    })

    it('validates arguments with the original schema and runs with the parsed input', async () => {
        const registry = createToolRegistry()
        registry.register({
            name: 'double',
            description: 'Doubles a number given as text.',
            inputSchema: z.object({ value: z.string().transform(Number) }),
            execute: ({ value }) => value * 2,
        })
        const tool = registry.get('double')
        assert.ok(tool)

        const valid = await tool.validate({ value: '21' })
        assert.ok(valid.success)
        assert.equal(await valid.execute(), 42)

        const invalid = await tool.validate({ value: 21 })
        assert.ok(!invalid.success)
        assert.match(invalid.message, /value/)
    })
})
