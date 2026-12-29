import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { tool, ToolInputParsingException } from '@langchain/core/tools'
import { z } from 'zod'
import type { ExternalTool } from './tool.registry'
import { createToolRegistry, ToolError } from './tool.registry'

// Same text as the registry's context parameter description.
const CONTEXT_DESCRIPTION =
    'A short, specific statement of what this call is for: the purpose, the selected items, ' +
    'which value belongs to which item, and any assumptions or estimates. ' +
    'It is kept with the result for your final answer. Do not include reasoning steps.'

const echoSchema = z.object({ text: z.string().describe('What to repeat') })
const echo = (name = 'echo') =>
    tool(({ text }) => text, { name, description: 'Repeats the text.', schema: echoSchema })
const echoTool = echo()
const noSignal = () => new AbortController().signal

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
            assert.throws(() => registry.register(echo(name)), /Invalid tool name/)
        }
    })

    it('generates definitions from the Zod input schema, with the shared context first', () => {
        const registry = createToolRegistry()
        registry.register(echoTool)
        registry.register(
            tool(({ text, times }) => text.repeat(times), {
                name: 'repeat',
                description: 'Repeats the text n times.',
                schema: z.object({ text: z.string(), times: z.int().default(1) }),
            }),
        )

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
        registry.register(
            tool(() => null, { name: 'ping', description: 'Pings.', schema: z.object({}) }),
        )
        assert.deepEqual(registry.definitions()[0].parameters.required, ['context'])
    })

    it('rejects a tool with its own context argument', () => {
        const registry = createToolRegistry()
        assert.throws(
            () =>
                registry.register(
                    tool(() => null, {
                        name: 'note',
                        description: 'Notes.',
                        schema: z.object({ context: z.string() }),
                    }),
                ),
            /cannot have its own "context" argument/,
        )
    })

    // A schema that is not an object is a type error: LocalTool requires z.object().
    it('rejects input schemas that cannot be converted', () => {
        const registry = createToolRegistry()
        assert.throws(
            () =>
                registry.register(
                    tool(() => null, {
                        name: 'at',
                        description: 'Takes a date.',
                        schema: z.object({ at: z.date() }),
                    }),
                ),
            /cannot be converted to JSON Schema/,
        )
    })

    describe('context', () => {
        // A strict schema fails if the context ever reached the tool's input.
        const registry = createToolRegistry()
        let runs = 0
        registry.register(
            tool(
                ({ text }) => {
                    runs += 1
                    return text
                },
                {
                    name: 'strict_echo',
                    description: 'Repeats the text.',
                    schema: z.strictObject({ text: z.string() }),
                },
            ),
        )
        const strictEcho = registry.get('strict_echo')
        assert.ok(strictEcho)

        it('accepts a call with context and removes it before the tool runs', async () => {
            const validation = await strictEcho.validate({
                context: 'Repeat the greeting',
                text: 'hi',
            })
            assert.ok(validation.success)
            assert.equal(await validation.execute(noSignal()), 'hi')
        })

        const invalid: [string, unknown][] = [
            ['missing', { text: 'hi' }],
            ['empty', { context: '', text: 'hi' }],
            ['whitespace-only', { context: ' \n\t ', text: 'hi' }],
            ['not a string', { context: 42, text: 'hi' }],
        ]
        for (const [name, args] of invalid) {
            it(`rejects a ${name} context`, async () => {
                const validation = await strictEcho.validate(args)
                assert.ok(!validation.success)
                assert.match(validation.message, /context/)
            })
        }

        // The tool's own arguments are checked by LangChain when it runs, so with an
        // invalid context they are not checked at all: the tool never runs.
        it('reports only the context error when the other arguments are invalid too', async () => {
            const before = runs
            const validation = await strictEcho.validate({ text: 5 })
            assert.ok(!validation.success)
            assert.match(validation.message, /context/)
            assert.doesNotMatch(validation.message, /at text/)
            assert.equal(runs, before)
        })

        it('rejects arguments that are not an object', async () => {
            for (const args of ['hi', null, ['hi'], undefined]) {
                const validation = await strictEcho.validate(args)
                assert.ok(!validation.success)
            }
        })
    })

    describe('running a local tool through LangChain', () => {
        const registry = createToolRegistry()
        let runs = 0
        registry.register(
            tool(
                ({ value }) => {
                    runs += 1
                    return value * 2
                },
                {
                    name: 'double',
                    description: 'Doubles a number given as text.',
                    schema: z.object({ value: z.string().transform(Number) }),
                },
            ),
        )
        registry.register(
            tool(() => new Date(0), { name: 'date', description: 'A date.', schema: z.object({}) }),
        )
        const double = registry.get('double')
        assert.ok(double)

        it('validates arguments with the original schema and runs with the parsed input', async () => {
            const valid = await double.validate({ context: 'Double 21', value: '21' })
            assert.ok(valid.success)
            assert.equal(await valid.execute(noSignal()), 42)
        })

        it('rejects invalid arguments without running the tool', async () => {
            const before = runs
            const validation = await double.validate({ context: 'Double 21', value: 21 })
            assert.ok(validation.success)
            await assert.rejects(validation.execute(noSignal()), (error: unknown) => {
                assert.ok(error instanceof ToolInputParsingException)
                assert.match(error.message, /value/)
                return true
            })
            assert.equal(runs, before)
        })

        it('does not start the tool when the deadline signal has fired', async () => {
            const before = runs
            const validation = await double.validate({ context: 'Double 21', value: '21' })
            assert.ok(validation.success)
            await assert.rejects(validation.execute(AbortSignal.abort()))
            assert.equal(runs, before)
        })

        it('rejects a result that is not JSON', async () => {
            const validation = await registry.get('date')?.validate({ context: 'Get a date' })
            assert.ok(validation?.success)
            await assert.rejects(validation.execute(noSignal()), (error: unknown) => {
                assert.ok(error instanceof ToolError)
                assert.equal(error.message, 'The tool returned an invalid result.')
                return true
            })
        })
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
            registry.register(echo())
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
            const searchGames = registry.get('searchGames')
            assert.ok(searchGames)

            // Tool-specific arguments are not validated here, even when wrong.
            const valid = await searchGames.validate({
                context: 'Find RPGs',
                genre: 'RPG',
                limit: 'many',
            })
            assert.ok(valid.success)
            const signal = new AbortController().signal
            assert.deepEqual(await valid.execute(signal), {
                received: { genre: 'RPG', limit: 'many' },
            })
            assert.equal(receivedSignal, signal)

            for (const args of [{ genre: 'RPG' }, { context: '  ', genre: 'RPG' }, 'RPG']) {
                const invalid = await searchGames.validate(args)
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
            await assert.rejects(valid.execute(noSignal()), /Server says no/)
        })
    })
})
