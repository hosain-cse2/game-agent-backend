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

    it('generates definitions from the Zod input schema, with the shared context first', () => {
        const registry = createToolRegistry()
        registry.register(echoTool)
        registry.register({
            name: 'repeat',
            description: 'Repeats the text n times.',
            inputSchema: z.object({ text: z.string(), times: z.int().default(1) }),
            execute: ({ text, times }) => text.repeat(times),
        })

        const [echo, repeat] = registry.definitions()
        const context = (echo.parameters.properties as Record<string, unknown>).context
        assert.deepEqual(echo, {
            name: 'echo',
            description: 'Repeats the text.',
            parameters: {
                type: 'object',
                properties: {
                    context,
                    text: { type: 'string', description: 'What to repeat' },
                },
                required: ['context', 'text'],
            },
        })
        assert.deepEqual(repeat.parameters, {
            type: 'object',
            properties: {
                context,
                text: { type: 'string' },
                // Input side: the model may leave out what has a default.
                times: {
                    type: 'integer',
                    default: 1,
                    minimum: -9007199254740991,
                    maximum: 9007199254740991,
                },
            },
            required: ['context', 'text'],
        })
        assert.equal((context as { type: string }).type, 'string')
        assert.equal('$schema' in echo.parameters, false)
    })

    it('adds the context to tools without arguments too', () => {
        const registry = createToolRegistry()
        registry.register({ ...echoTool, inputSchema: z.object({}), execute: () => null })
        assert.deepEqual(registry.definitions()[0].parameters.required, ['context'])
    })

    it('rejects a tool with its own context argument', () => {
        const registry = createToolRegistry()
        assert.throws(
            () =>
                registry.register({
                    ...echoTool,
                    inputSchema: z.object({ context: z.string() }),
                    execute: () => null,
                }),
            /cannot have its own "context" argument/,
        )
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

    describe('context', () => {
        // A strict schema fails if the context ever reached the tool's input.
        const registry = createToolRegistry()
        registry.register({
            name: 'strict_echo',
            description: 'Repeats the text.',
            inputSchema: z.strictObject({ text: z.string() }),
            execute: ({ text }) => text,
        })
        const tool = registry.get('strict_echo')
        assert.ok(tool)

        it('accepts a call with context and removes it before the tool runs', async () => {
            const validation = await tool.validate({ context: 'Repeat the greeting', text: 'hi' })
            assert.ok(validation.success)
            assert.equal(await validation.execute(), 'hi')
        })

        const invalid: [string, unknown][] = [
            ['missing', { text: 'hi' }],
            ['empty', { context: '', text: 'hi' }],
            ['whitespace-only', { context: ' \n\t ', text: 'hi' }],
            ['not a string', { context: 42, text: 'hi' }],
        ]
        for (const [name, args] of invalid) {
            it(`rejects a ${name} context`, async () => {
                const validation = await tool.validate(args)
                assert.ok(!validation.success)
                assert.match(validation.message, /context/)
            })
        }

        it('reports context and argument errors together', async () => {
            const validation = await tool.validate({ text: 5 })
            assert.ok(!validation.success)
            assert.match(validation.message, /context/)
            assert.match(validation.message, /text/)
        })

        it('rejects arguments that are not an object', async () => {
            for (const args of ['hi', null, ['hi'], undefined]) {
                const validation = await tool.validate(args)
                assert.ok(!validation.success)
            }
        })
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

        const valid = await tool.validate({ context: 'Double 21', value: '21' })
        assert.ok(valid.success)
        assert.equal(await valid.execute(), 42)

        const invalid = await tool.validate({ context: 'Double 21', value: 21 })
        assert.ok(!invalid.success)
        assert.match(invalid.message, /value/)
    })
})
