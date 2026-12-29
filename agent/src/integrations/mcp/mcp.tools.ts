import type { CallToolResult, Client, Tool as McpTool } from '@modelcontextprotocol/client'
import { ProtocolError, SdkError, SdkErrorCode } from '@modelcontextprotocol/client'
import type { Logger } from '../../core/logging/logger'
import type { ExternalTool } from '../../features/tools/tool.registry'
import { ToolError } from '../../features/tools/tool.registry'
import type { JsonValue } from '../llm/llm.types'
import { isJsonValue } from '../llm/llm.types'

// Upper limit for one call. The run's deadline signal can end it sooner, so the
// effective limit is min(10 s, time left in the run).
export const MCP_TOOL_TIMEOUT_MS = 10_000

// Tool error texts come from the server; long ones are cut so they can't flood the context.
const MAX_ERROR_TEXT = 500

// The text of a result, or undefined if it has no content or any non-text content
// (images, audio and resources aren't supported yet).
const textOf = (result: CallToolResult): string | undefined => {
    if (result.content.length === 0) return undefined
    const texts: string[] = []
    for (const block of result.content) {
        if (block.type !== 'text') return undefined
        texts.push(block.text)
    }
    return texts.join('\n')
}

// One value for the model: structuredContent if present, otherwise the text.
// Never both, because servers usually send the same data twice.
const toToolResult = (result: CallToolResult): JsonValue => {
    if (result.isError === true) {
        // Usually a validation message the model can use to correct its arguments.
        const text = textOf(result)?.trim()
        throw new ToolError(text ? text.slice(0, MAX_ERROR_TEXT) : 'The tool reported an error.')
    }
    if (result.structuredContent !== undefined) {
        if (!isJsonValue(result.structuredContent)) {
            throw new ToolError('The tool returned an invalid result.')
        }
        return result.structuredContent
    }
    const text = textOf(result)
    if (text === undefined) {
        throw new ToolError('The tool returned a result GameAgent cannot use.')
    }
    return text
}

// Errors from the SDK become messages written for the model, never the SDK's own
// text. The reason is logged instead.
const toToolError = (error: unknown, deadline: AbortSignal, timeoutMs: number): ToolError => {
    // A timeout and an abort both arrive as REQUEST_TIMEOUT: only our signal tells them apart.
    if (deadline.aborted) return new ToolError('Stopped: the request ran out of time.')
    if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
        return new ToolError(`The tool did not respond within ${timeoutMs / 1000} seconds.`)
    }
    if (error instanceof SdkError && error.code === SdkErrorCode.InvalidResult) {
        // The result didn't match the tool's declared output schema.
        return new ToolError('The tool returned an invalid result.')
    }
    if (error instanceof ProtocolError) return new ToolError('The tool server rejected the call.')
    // Not connected, connection closed or any other transport failure.
    return new ToolError('The tool is unavailable.')
}

const reasonOf = (error: unknown): string =>
    error instanceof SdkError || error instanceof ProtocolError
        ? String(error.code)
        : error instanceof Error
          ? error.message
          : 'unknown'

type ExternalToolOptions = {
    // The connection to the server that owns the tool: every call goes to it.
    client: Client
    // The configured server name, for logs.
    serverName: string
    tool: McpTool
    logger: Logger
    timeoutMs?: number
}

// An MCP tool as a registry tool: same name, description and input schema. The
// server validates the arguments; GameAgent only adds and removes `context`.
export const toExternalTool = ({
    client,
    serverName,
    tool,
    logger,
    timeoutMs = MCP_TOOL_TIMEOUT_MS,
}: ExternalToolOptions): ExternalTool => ({
    name: tool.name,
    description: tool.description ?? tool.title ?? '',
    parameters: tool.inputSchema,
    execute: async (input, deadline) => {
        let result: CallToolResult
        try {
            result = await client.callTool(
                { name: tool.name, arguments: input },
                { timeout: timeoutMs, signal: deadline },
            )
        } catch (error) {
            const toolError = toToolError(error, deadline, timeoutMs)
            logger.info('MCP tool call failed', {
                server: serverName,
                tool: tool.name,
                reason: reasonOf(error),
            })
            throw toolError
        }
        return toToolResult(result)
    },
})
