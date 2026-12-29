import type { ToolCall } from '@langchain/core/messages'
import { z } from 'zod'
import type { JsonSchema, JsonValue, LlmToolDefinition } from '../../integrations/llm/llm.types'
import { isJsonValue } from '../../integrations/llm/llm.types'

// A backend-owned tool, made with LangChain's tool(). The Zod schema is the single
// source of truth: invoke() validates the model's arguments with it before running
// the tool, and the registry generates the JSON Schema from it. Throw ToolError
// for an expected failure the model may see; any other error is reported as a
// generic failure. The result must be JSON; it is checked when the tool returns.
// Only what the registry uses is listed, so every LangChain tool() with a Zod
// object schema fits.
export type LocalTool = {
    readonly name: string
    // Tells the model what the tool does and when to use it.
    readonly description: string
    readonly schema: z.ZodObject
    // Invalid arguments reject with LangChain's ToolInputParsingException.
    invoke(call: ToolCall, config: { signal: AbortSignal }): Promise<unknown>
}

// A tool that validates its own arguments, e.g. one run by another process. It
// has a plain JSON Schema instead of a Zod schema, and the registry passes it
// through unchanged apart from adding `context`.
export type ExternalTool = {
    readonly name: string
    readonly description: string
    // JSON Schema of an object: the tool's own arguments, without `context`.
    readonly parameters: JsonSchema
    // Receives the arguments without `context`, not validated by the registry.
    // The signal fires at the agent run's deadline. Throw ToolError for an
    // expected failure the model may see.
    readonly execute: (
        input: Readonly<Record<string, unknown>>,
        signal: AbortSignal,
    ) => Promise<JsonValue>
}

// An expected failure whose message is written for the model, e.g. division by zero.
export class ToolError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'ToolError'
    }
}

// The result of checking GameAgent's own contract, the context. The tool checks
// its other arguments itself when it runs: a local tool through invoke(), an
// external tool on its server.
export type ArgumentValidation =
    | {
          readonly success: true
          // The signal fires at the agent run's deadline; tools may ignore it.
          readonly execute: (signal: AbortSignal) => Promise<JsonValue>
      }
    | { readonly success: false; readonly message: string }

// A registered tool, local or external, in one form, so they can share one Map.
export type RegisteredTool = {
    readonly definition: LlmToolDefinition
    readonly validate: (args: unknown) => Promise<ArgumentValidation>
}

export type ToolRegistry = {
    register: (tool: LocalTool) => void
    registerExternal: (tool: ExternalTool) => void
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

const NOT_AN_OBJECT = { success: false, message: 'The arguments must be a JSON object.' } as const

// Adds the required context to a tool's JSON Schema. Used for Zod and external
// tools alike, so both reach the model in the same form. Never changes `schema`.
const withContext = (toolName: string, schema: JsonSchema): JsonSchema => {
    if (schema.type !== 'object') {
        throw new Error(`The input schema of tool "${toolName}" must be an object`)
    }
    const properties = schema.properties ?? {}
    if (!isRecord(properties)) {
        throw new Error(`The input schema of tool "${toolName}" has invalid "properties"`)
    }
    const required = schema.required ?? []
    if (!Array.isArray(required) || !required.every((key) => typeof key === 'string')) {
        throw new Error(`The input schema of tool "${toolName}" has invalid "required"`)
    }
    if ('context' in properties) {
        throw new Error(`Tool "${toolName}" cannot have its own "context" argument`)
    }
    // $schema is metadata, not a constraint, and providers don't need it.
    const { $schema: _metadata, ...parameters } = schema
    // Context first, so it reads as the first argument to write.
    return {
        ...parameters,
        properties: { context: CONTEXT_PARAMETER, ...properties },
        required: ['context', ...required],
    }
}

// Not LangChain's toJsonSchema(): it marks fields that have a default as required,
// so the model would have to send them.
const toParameters = (tool: LocalTool): JsonSchema => {
    let schema: JsonSchema
    try {
        // 'input': the model writes the arguments before defaults and transforms apply.
        schema = z.toJSONSchema(tool.schema, { io: 'input' })
    } catch (error) {
        throw new Error(
            `The input schema of tool "${tool.name}" cannot be converted to JSON Schema`,
            {
                cause: error,
            },
        )
    }
    return withContext(tool.name, schema)
}

// Checks the context, removes it and hands the other arguments to `run` only
// when the context is valid. The same for local and external tools.
const checkContext =
    (
        run: (input: Readonly<Record<string, unknown>>, signal: AbortSignal) => Promise<JsonValue>,
    ): RegisteredTool['validate'] =>
    (args) => {
        if (!isRecord(args)) return Promise.resolve(NOT_AN_OBJECT)
        // The context is checked here and never reaches the tool.
        const { context, ...input } = args
        const contextResult = contextSchema.safeParse({ context })
        return Promise.resolve(
            contextResult.success
                ? { success: true, execute: (signal) => run(input, signal) }
                : { success: false, message: z.prettifyError(contextResult.error) },
        )
    }

// Runs a local tool through LangChain. The call has no id, so invoke() returns
// the tool's own value instead of a LangChain ToolMessage.
const invokeLocalTool =
    (tool: LocalTool) =>
    async (input: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<JsonValue> => {
        const output = await tool.invoke(
            { type: 'tool_call', name: tool.name, args: input },
            { signal },
        )
        if (!isJsonValue(output)) throw new ToolError('The tool returned an invalid result.')
        return output
    }

// Register tools once, when the app is built. Every mistake here is a bug in our
// own code, so it throws immediately instead of failing on a user's request.
export const createToolRegistry = (): ToolRegistry => {
    const tools = new Map<string, RegisteredTool>()

    const add = (
        name: string,
        description: string,
        parameters: JsonSchema,
        validate: RegisteredTool['validate'],
    ): void => {
        if (!TOOL_NAME_PATTERN.test(name)) {
            throw new Error(`Invalid tool name "${name}": use 1-64 letters, digits, "_" or "-"`)
        }
        if (tools.has(name)) {
            throw new Error(`A tool named "${name}" is already registered`)
        }
        tools.set(name, {
            definition: Object.freeze({ name, description, parameters }),
            validate,
        })
    }

    return {
        register: (tool) => {
            add(
                tool.name,
                tool.description,
                toParameters(tool),
                checkContext(invokeLocalTool(tool)),
            )
        },
        registerExternal: (tool) => {
            // A deep copy: the definition can't change, or be changed through, the caller's schema.
            const parameters = withContext(tool.name, structuredClone(tool.parameters))
            // Only GameAgent's own contract is checked here; the tool validates the rest.
            add(tool.name, tool.description, parameters, checkContext(tool.execute))
        },
        get: (name) => tools.get(name),
        definitions: () => [...tools.values()].map((tool) => tool.definition),
    }
}
