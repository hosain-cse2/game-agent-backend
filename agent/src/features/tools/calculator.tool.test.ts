import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ToolInputParsingException } from '@langchain/core/tools'
import { calculatorTool } from './calculator.tool'
import { executeToolCall } from './tool.executor'
import { createToolRegistry, ToolError } from './tool.registry'

const registry = createToolRegistry()
registry.register(calculatorTool)
const calculate = (args: unknown) =>
    executeToolCall(registry, {
        id: 'c1',
        name: 'calculate',
        arguments: { context: 'A test calculation', ...(args as object) },
    }).then((result) => result.output)

describe('calculatorTool', () => {
    const cases: [string, number[], number][] = [
        ['add', [2, 3], 5],
        ['add', [9.99, 29.99, 24.99], 64.97],
        ['subtract', [10, 3, 2], 5],
        ['multiply', [-4, 2.5, 2], -20],
        ['divide', [100, 4, 5], 5],
    ]
    for (const [operation, numbers, result] of cases) {
        it(`calculates ${operation} of ${numbers.join(', ')} left to right`, async () => {
            assert.deepEqual(await calculate({ operation, numbers }), {
                result: { operation, numbers, result },
            })
        })
    }

    it('is deterministic', async () => {
        const input = { operation: 'divide' as const, numbers: [1, 3] }
        assert.deepEqual(await calculatorTool.invoke(input), await calculatorTool.invoke(input))
    })

    it('is a LangChain tool that validates its own arguments', async () => {
        await assert.rejects(
            calculatorTool.invoke({ operation: 'add', numbers: [1] }),
            (error) => error instanceof ToolInputParsingException,
        )
    })

    it('reports division by zero as an error for the model', async () => {
        await assert.rejects(
            calculatorTool.invoke({ operation: 'divide', numbers: [1, 2, 0] }),
            (error) => error instanceof ToolError,
        )
        assert.deepEqual(await calculate({ operation: 'divide', numbers: [1, 0] }), {
            error: { code: 'execution_failed', message: 'Division by zero is undefined.' },
        })
    })

    it('rejects a result that is not finite', async () => {
        assert.deepEqual(await calculate({ operation: 'multiply', numbers: [1e308, 10] }), {
            error: { code: 'execution_failed', message: 'The result is too large to represent.' },
        })
    })

    it('rejects non-finite inputs and lists with fewer than two numbers', async () => {
        for (const numbers of [[Infinity, 1], [-Infinity, 1], [NaN, 1], [1], []]) {
            const output = await calculate({ operation: 'add', numbers })
            assert.ok('error' in output && output.error.code === 'invalid_arguments')
        }
    })

    it('describes its arguments to the model, after the shared context argument', () => {
        const { properties, required } = registry.definitions()[0].parameters as {
            properties: Record<string, unknown>
            required: string[]
        }
        assert.deepEqual(Object.keys(properties), ['context', 'operation', 'numbers'])
        assert.deepEqual(required, ['context', 'operation', 'numbers'])
        const { context: _context, ...business } = properties
        assert.deepEqual(business, {
            operation: { type: 'string', enum: ['add', 'subtract', 'multiply', 'divide'] },
            numbers: {
                type: 'array',
                items: { type: 'number' },
                minItems: 2,
                maxItems: 100,
                description:
                    'The numbers, in order. For subtract and divide, the first is the starting value.',
            },
        })
    })
})
