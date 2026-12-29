import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import type { LlmToolCall } from '../../integrations/llm/llm.types'
import { calculatorTool } from './calculator.tool'
import { executeToolCall, executeToolCalls } from './tool.executor'
import { createToolRegistry, ToolError } from './tool.registry'

const registry = createToolRegistry()
registry.register(calculatorTool)
registry.register(
    tool(
        async ({ text }) => {
            await new Promise((resolve) => setTimeout(resolve, 1))
            return text.toUpperCase()
        },
        {
            name: 'async_upper',
            description: 'Upper-cases text after a delay.',
            schema: z.object({ text: z.string() }),
        },
    ),
)
registry.register(
    tool(
        () => {
            throw new Error('SECRET connection string postgres://user:password@host')
        },
        { name: 'broken', description: 'Always fails.', schema: z.object({}) },
    ),
)
registry.register(
    tool(() => Promise.reject(new ToolError('Nothing found.')), {
        name: 'rejects',
        description: 'Fails asynchronously with an expected error.',
        schema: z.object({}),
    }),
)

// Adds the required context to object arguments (see tool.registry.test.ts for its rules).
const call = (name: string, args: unknown, id = 'call-1'): LlmToolCall => ({
    id,
    name,
    arguments:
        typeof args === 'object' && args !== null ? { context: 'A test call', ...args } : args,
})

describe('executeToolCall', () => {
    it('runs a synchronous tool and links the result to its call', async () => {
        assert.deepEqual(
            await executeToolCall(
                registry,
                call('calculate', { operation: 'add', numbers: [2, 3] }, 'c7'),
            ),
            {
                toolCallId: 'c7',
                name: 'calculate',
                output: { result: { operation: 'add', numbers: [2, 3], result: 5 } },
            },
        )
    })

    it('runs an asynchronous tool', async () => {
        const result = await executeToolCall(registry, call('async_upper', { text: 'hi' }))
        assert.deepEqual(result.output, { result: 'HI' })
    })

    it('reports an unknown tool', async () => {
        const result = await executeToolCall(registry, call('delete_everything', {}))
        assert.deepEqual(result.output, {
            error: { code: 'unknown_tool', message: 'No tool with this name exists.' },
        })
    })

    const invalidArguments: [string, unknown][] = [
        ['a wrong type', { operation: 'add', numbers: ['2', 3] }],
        ['too few numbers', { operation: 'add', numbers: [2] }],
        ['an unknown operation', { operation: 'power', numbers: [2, 3] }],
        ['no object at all', 'add 2 and 3'],
    ]
    for (const [name, args] of invalidArguments) {
        it(`reports invalid arguments for ${name}, without running the tool`, async () => {
            const result = await executeToolCall(registry, call('calculate', args))
            assert.ok('error' in result.output)
            assert.equal(result.output.error.code, 'invalid_arguments')
        })
    }

    it("passes on LangChain's schema errors, without the arguments", async () => {
        const result = await executeToolCall(
            registry,
            call('calculate', { operation: 'power', numbers: [2, 3] }),
        )
        assert.ok('error' in result.output)
        assert.equal(result.output.error.code, 'invalid_arguments')
        // The invalid field and the allowed values, not LangChain's exact wording.
        assert.match(result.output.error.message, /at operation/)
        assert.match(result.output.error.message, /"add"\|"subtract"\|"multiply"\|"divide"/)
        assert.doesNotMatch(result.output.error.message, /power/)
    })

    it('reports a missing context as invalid arguments', async () => {
        const result = await executeToolCall(registry, {
            id: 'c1',
            name: 'calculate',
            arguments: { operation: 'add', numbers: [2, 3] },
        })
        assert.ok('error' in result.output)
        assert.equal(result.output.error.code, 'invalid_arguments')
        assert.match(result.output.error.message, /at context/)
    })

    it('hides the details of an unexpected failure', async () => {
        const result = await executeToolCall(registry, call('broken', {}))
        assert.deepEqual(result.output, {
            error: { code: 'execution_failed', message: 'The tool failed unexpectedly.' },
        })
        assert.doesNotMatch(JSON.stringify(result), /SECRET|password|at /)
    })

    it('passes on the message of an expected ToolError, also when rejected asynchronously', async () => {
        const result = await executeToolCall(registry, call('rejects', {}))
        assert.deepEqual(result.output, {
            error: { code: 'execution_failed', message: 'Nothing found.' },
        })
    })
})

describe('executeToolCalls', () => {
    it('runs every call in order, one at a time, and keeps that order', async () => {
        const order: string[] = []
        const tracked = createToolRegistry()
        tracked.register(
            tool(
                async ({ label, delay }) => {
                    order.push(`start ${label}`)
                    await new Promise((resolve) => setTimeout(resolve, delay))
                    order.push(`end ${label}`)
                    return label
                },
                {
                    name: 'track',
                    description: 'Records its label.',
                    schema: z.object({ label: z.string(), delay: z.number() }),
                },
            ),
        )

        const results = await executeToolCalls(tracked, [
            call('track', { label: 'slow', delay: 10 }, 'a'),
            call('missing', {}, 'b'),
            call('track', { label: 'fast', delay: 0 }, 'c'),
        ])

        assert.deepEqual(order, ['start slow', 'end slow', 'start fast', 'end fast'])
        assert.deepEqual(
            results.map((result) => result.toolCallId),
            ['a', 'b', 'c'],
        )
        assert.equal('error' in results[1].output, true)
    })
})

describe('the deadline signal', () => {
    it('is passed to the tool', async () => {
        const tracked = createToolRegistry()
        let received: AbortSignal | undefined
        tracked.registerExternal({
            name: 'remote',
            description: 'A remote tool.',
            parameters: { type: 'object' },
            execute: (_input, signal) => {
                received = signal
                return Promise.resolve('ok')
            },
        })
        const signal = new AbortController().signal

        const [result] = await executeToolCalls(tracked, [call('remote', {})], undefined, signal)

        assert.deepEqual(result.output, { result: 'ok' })
        assert.equal(received, signal)
    })

    it('stops a call from starting once the deadline has passed', async () => {
        let ran = false
        const tracked = createToolRegistry()
        tracked.register(
            tool(
                () => {
                    ran = true
                    return 'ran'
                },
                { name: 'never', description: 'Must not run.', schema: z.object({}) },
            ),
        )

        const result = await executeToolCall(tracked, call('never', {}), AbortSignal.abort())

        assert.equal(ran, false)
        assert.deepEqual(result.output, {
            error: { code: 'execution_failed', message: 'Not run: the request ran out of time.' },
        })
    })
})
