import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { z } from 'zod'
import type { ExternalTool, Tool } from './tool.registry'
import { createToolRegistry, ToolError } from './tool.registry'

// Same text as the registry's context parameter description.
const CONTEXT_DESCRIPTION =
    'A short, specific statement of what this call is for: the purpose, the selected items, ' +
    'which value belongs to which item, and any assumptions or estimates. ' +
    'It is kept with the result for your final answer. Do not include reasoning steps.'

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
            assert.equal(await validation.execute(new AbortController().signal), 'hi')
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
        assert.equal(await valid.execute(new AbortController().signal), 42)

        const invalid = await tool.validate({ context: 'Double 21', value: 21 })
        assert.ok(!invalid.success)
        assert.match(invalid.message, /value/)
    })

    describe('external tools', () => {
        // A JSON Schema as an MCP server would send it.
        const searchSchema = {
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            type: 'object',
            properties: {
                genre: { type: 'string', minLength: 1 },
                limit: { type: 'integer', minimum: 1, maximum: 10 },
            },
            required: ['genre', 'limit'],
        }
        const external = (overrides: Partial<ExternalTool> = {}): ExternalTool => ({
            name: 'searchGames',
            description: 'Searches games.',
            parameters: searchSchema,
            execute: (input) =>
                Promise.resolve({ received: { ...input } as Record<string, string> }),
            ...overrides,
        })

        it('passes the JSON Schema through, adding only the context and dropping $schema', () => {
            const registry = createToolRegistry()
            registry.registerExternal(external())

            const [definition] = registry.definitions()
            const { context, ...properties } = definition.parameters.properties as Record<
                string,
                unknown
            >
            assert.deepEqual(context, { type: 'string', description: CONTEXT_DESCRIPTION })
            assert.deepEqual(
                { ...definition, parameters: { ...definition.parameters, properties } },
                {
                    name: 'searchGames',
                    description: 'Searches games.',
                    parameters: {
                        type: 'object',
                        properties: {
                            genre: { type: 'string', minLength: 1 },
                            limit: { type: 'integer', minimum: 1, maximum: 10 },
                        },
                        required: ['context', 'genre', 'limit'],
                    },
                },
            )
        })

        it('uses the same context parameter as local tools', () => {
            const registry = createToolRegistry()
            registry.register(echoTool)
            registry.registerExternal(external())
            const [local, remote] = registry
                .definitions()
                .map(
                    (definition) =>
                        (definition.parameters.properties as Record<string, unknown>).context,
                )
            assert.deepEqual(remote, local)
        })

        it('never changes the original schema, and is not changed through it', () => {
            const original = structuredClone(searchSchema)
            const registry = createToolRegistry()
            registry.registerExternal(external())
            assert.deepEqual(searchSchema, original)

            const genre = (searchSchema.properties as Record<string, Record<string, unknown>>).genre
            genre.minLength = 99
            const registered = registry.definitions()[0].parameters.properties as Record<
                string,
                Record<string, unknown>
            >
            assert.equal(registered.genre.minLength, 1)
            genre.minLength = 1
        })

        it('rejects schemas that are not objects or are malformed, and its own context', () => {
            const invalid: [Record<string, unknown>, RegExp][] = [
                [{ type: 'string' }, /must be an object/],
                [{ type: 'object', properties: [] }, /invalid "properties"/],
                [{ type: 'object', required: 'genre' }, /invalid "required"/],
                [{ type: 'object', required: [1] }, /invalid "required"/],
                [{ type: 'object', properties: { context: { type: 'string' } } }, /own "context"/],
            ]
            for (const [parameters, message] of invalid) {
                assert.throws(
                    () => createToolRegistry().registerExternal(external({ parameters })),
                    message,
                )
            }
        })

        it('rejects duplicate names, also across local and external tools', () => {
            const registry = createToolRegistry()
            registry.register(echoTool)
            assert.throws(
                () => registry.registerExternal(external({ name: 'echo' })),
                /already registered/,
            )
            registry.registerExternal(external())
            assert.throws(() => registry.registerExternal(external()), /already registered/)
            assert.throws(
                () => registry.registerExternal(external({ name: 'bad name' })),
                /Invalid tool name/,
            )
        })

        it('checks the context, removes it and leaves the other arguments to the tool', async () => {
            const registry = createToolRegistry()
            let receivedSignal: AbortSignal | undefined
            registry.registerExternal(
                external({
                    execute: (input, signal) => {
                        receivedSignal = signal
                        return Promise.resolve({ received: { ...input } as Record<string, string> })
                    },
                }),
            )
            const tool = registry.get('searchGames')
            assert.ok(tool)

            // Tool-specific arguments are not validated here, even when wrong.
            const valid = await tool.validate({ context: 'Find RPGs', genre: 'RPG', limit: 'many' })
            assert.ok(valid.success)
            const signal = new AbortController().signal
            assert.deepEqual(await valid.execute(signal), {
                received: { genre: 'RPG', limit: 'many' },
            })
            assert.equal(receivedSignal, signal)

            for (const args of [{ genre: 'RPG' }, { context: '  ', genre: 'RPG' }, 'RPG']) {
                const invalid = await tool.validate(args)
                assert.ok(!invalid.success)
            }
        })

        it('passes on errors from the tool', async () => {
            const registry = createToolRegistry()
            registry.registerExternal(
                external({ execute: () => Promise.reject(new ToolError('Server says no')) }),
            )
            const valid = await registry.get('searchGames')?.validate({ context: 'Try' })
            assert.ok(valid?.success)
            await assert.rejects(
                Promise.resolve(valid.execute(new AbortController().signal)),
                /Server says no/,
            )
        })
    })
})
