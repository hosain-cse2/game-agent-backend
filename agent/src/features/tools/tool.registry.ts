import { z } from 'zod'
import type { JsonValue, LlmToolDefinition } from '../../integrations/llm/llm.types'

// A backend-owned tool. The Zod schema is the single source of truth: it
// validates the model's arguments, types `execute` and generates the JSON Schema.
export type Tool<Schema extends z.ZodType = z.ZodType> = {
    readonly name: string
    // Tells the model what the tool does and when to use it.
    readonly description: string
    readonly inputSchema: Schema
    // Receives validated input only. Throw ToolError for an expected failure the
    // model may see; any other error is reported as a generic failure.
    readonly execute: (input: z.output<Schema>) => JsonValue | Promise<JsonValue>
}

// An expected failure whose message is written for the model, e.g. division by zero.
export class ToolError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'ToolError'
    }
}

export type ArgumentValidation =
    | { readonly success: true; readonly execute: () => JsonValue | Promise<JsonValue> }
    | { readonly success: false; readonly message: string }

// A registered tool with its schema type erased, so tools with different schemas
// can share one Map without casts. validate() keeps the typed input in a closure.
export type RegisteredTool = {
    readonly definition: LlmToolDefinition
    readonly validate: (args: unknown) => Promise<ArgumentValidation>
}

export type ToolRegistry = {
    register: <Schema extends z.ZodType>(tool: Tool<Schema>) => void
    get: (name: string) => RegisteredTool | undefined
    // What the model is told about every registered tool, in registration order.
    definitions: () => LlmToolDefinition[]
}

// Accepted by every major provider (Gemini allows more characters, others don't).
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

const toParameters = (tool: Tool): LlmToolDefinition['parameters'] => {
    let schema: Record<string, unknown>
    try {
        // 'input': the model writes the arguments before defaults and transforms apply.
        schema = z.toJSONSchema(tool.inputSchema, { io: 'input' })
    } catch (error) {
        throw new Error(
            `The input schema of tool "${tool.name}" cannot be converted to JSON Schema`,
            {
                cause: error,
            },
        )
    }
    if (schema.type !== 'object') {
        throw new Error(`The input schema of tool "${tool.name}" must be an object`)
    }
    // $schema is metadata, not a constraint, and providers don't need it.
    const { $schema: _metadata, ...parameters } = schema
    return parameters
}

// Register tools once, when the app is built. Every mistake here is a bug in our
// own code, so it throws immediately instead of failing on a user's request.
export const createToolRegistry = (): ToolRegistry => {
    const tools = new Map<string, RegisteredTool>()

    return {
        register: (tool) => {
            if (!TOOL_NAME_PATTERN.test(tool.name)) {
                throw new Error(
                    `Invalid tool name "${tool.name}": use 1-64 letters, digits, "_" or "-"`,
                )
            }
            if (tools.has(tool.name)) {
                throw new Error(`A tool named "${tool.name}" is already registered`)
            }
            tools.set(tool.name, {
                definition: Object.freeze({
                    name: tool.name,
                    description: tool.description,
                    parameters: toParameters(tool),
                }),
                validate: async (args) => {
                    const result = await tool.inputSchema.safeParseAsync(args)
                    return result.success
                        ? { success: true, execute: () => tool.execute(result.data) }
                        : { success: false, message: z.prettifyError(result.error) }
                },
            })
        },
        get: (name) => tools.get(name),
        definitions: () => [...tools.values()].map((tool) => tool.definition),
    }
}
