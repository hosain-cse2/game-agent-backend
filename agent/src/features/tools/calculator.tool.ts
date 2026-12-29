import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { ToolError } from './tool.registry'

// z.number() already rejects NaN and Infinity (and JSON can't carry them anyway).
const calculatorInputSchema = z.object({
    operation: z.enum(['add', 'subtract', 'multiply', 'divide']),
    numbers: z
        .array(z.number())
        .min(2)
        .max(100)
        .describe(
            'The numbers, in order. For subtract and divide, the first is the starting value.',
        ),
})

type Operation = z.output<typeof calculatorInputSchema>['operation']

const OPERATIONS: Record<Operation, (a: number, b: number) => number> = {
    add: (a, b) => a + b,
    subtract: (a, b) => a - b,
    multiply: (a, b) => a * b,
    divide: (a, b) => a / b,
}

// Deterministic arithmetic with JavaScript numbers (IEEE 754 doubles), so results
// can have tiny rounding errors, e.g. 0.1 + 0.2 = 0.30000000000000004.
// A LangChain tool: invoke() validates the arguments with the schema, then runs it.
export const calculatorTool = tool(
    ({ operation, numbers }) => {
        // Applied left to right: subtract [10, 3, 2] = (10 - 3) - 2.
        const [first, ...rest] = numbers
        if (operation === 'divide' && rest.includes(0)) {
            throw new ToolError('Division by zero is undefined.')
        }
        const result = rest.reduce(OPERATIONS[operation], first)
        if (!Number.isFinite(result)) {
            throw new ToolError('The result is too large to represent.')
        }
        return { operation, numbers, result }
    },
    {
        name: 'calculate',
        // Allows numbers the model determines itself. In live tests (2026-12-20) the model
        // then called it with guessed values before choosing items, so the tool result
        // and the final answer can disagree (see README "Tool calling").
        description:
            'Performs arithmetic operations on a list of numbers. ' +
            'Use this tool when a calculation is required, including calculations involving numbers ' +
            'provided by the user, retrieved from external sources, or determined by the model. ' +
            'Do not present estimated or unverified values as verified facts.',
        schema: calculatorInputSchema,
    },
)
