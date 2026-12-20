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

// ---- Tool-call context ----
// Every tool call must say, in a required `context` argument, what it is for:
// the final answer comes from a second inference, which sees the call (with its
// context) and the result, but nothing the model didn't write down. The registry
// adds and checks it for every tool, and removes it before the tool runs, so tools
// never see it and never handle it themselves.

const CONTEXT_PARAMETER = {
    type: 'string',
    description:
        'A short, specific statement of what this call is for: the purpose, the selected items, ' +
        'which value belongs to which item, and any assumptions or estimates. ' +
        'It is kept with the result for your final answer. Do not include reasoning steps.',
}

const contextSchema = z.object({
    context: z.string().trim().min(1, 'Describe what this call is for'),
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)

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
    const properties = isRecord(schema.properties) ? schema.properties : {}
    if ('context' in properties) {
        throw new Error(`Tool "${tool.name}" cannot have its own "context" argument`)
    }
    const required = Array.isArray(schema.required)
        ? schema.required.filter((key): key is string => typeof key === 'string')
        : []
    // $schema is metadata, not a constraint, and providers don't need it.
    const { $schema: _metadata, ...parameters } = schema
    // Context first, so it reads as the first argument to write.
    return {
        ...parameters,
        properties: { context: CONTEXT_PARAMETER, ...properties },
        required: ['context', ...required],
    }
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
                    if (!isRecord(args)) {
                        return { success: false, message: 'The arguments must be a JSON object.' }
                    }
                    // The context is checked here and never reaches the tool.
                    const { context, ...input } = args
                    const contextResult = contextSchema.safeParse({ context })
                    const inputResult = await tool.inputSchema.safeParseAsync(input)
                    if (contextResult.success && inputResult.success) {
                        return { success: true, execute: () => tool.execute(inputResult.data) }
                    }
                    const message = [contextResult, inputResult]
                        .flatMap((result) =>
                            result.success ? [] : [z.prettifyError(result.error)],
                        )
                        .join('\n')
                    return { success: false, message }
                },
            })
        },
        get: (name) => tools.get(name),
        definitions: () => [...tools.values()].map((tool) => tool.definition),
    }
}
