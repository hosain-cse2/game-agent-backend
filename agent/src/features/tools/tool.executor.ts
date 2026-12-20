import type { LlmToolCall, LlmToolOutput, LlmToolResult } from '../../integrations/llm/llm.types'
import type { ToolRegistry } from './tool.registry'
import { ToolError } from './tool.registry'

// Never throws: every failure becomes an error result the model can read. The
// messages are written here, so no stack trace, internal error text or
// credential can reach the model.
export const executeToolCall = async (
    registry: ToolRegistry,
    call: LlmToolCall,
): Promise<LlmToolResult> => {
    const answer = (output: LlmToolOutput): LlmToolResult => ({
        toolCallId: call.id,
        name: call.name,
        output,
    })

    const tool = registry.get(call.name)
    if (tool === undefined) {
        return answer({
            error: { code: 'unknown_tool', message: 'No tool with this name exists.' },
        })
    }

    try {
        const validation = await tool.validate(call.arguments)
        if (!validation.success) {
            return answer({ error: { code: 'invalid_arguments', message: validation.message } })
        }
        return answer({ result: await validation.execute() })
    } catch (error) {
        const message = error instanceof ToolError ? error.message : 'The tool failed unexpectedly.'
        return answer({ error: { code: 'execution_failed', message } })
    }
}

// One after another, in the order the model asked for them. Results keep that order.
export const executeToolCalls = async (
    registry: ToolRegistry,
    calls: readonly LlmToolCall[],
): Promise<LlmToolResult[]> => {
    const results: LlmToolResult[] = []
    for (const call of calls) {
        results.push(await executeToolCall(registry, call))
    }
    return results
}
