import { ToolInputParsingException } from '@langchain/core/tools'
import type { LlmToolCall, LlmToolOutput, LlmToolResult } from '../../integrations/llm/llm.types'
import type { ToolRegistry } from './tool.registry'
import { ToolError } from './tool.registry'

const NEVER_ABORTED = new AbortController().signal

// Never throws: every failure becomes an error result the model can read. The
// messages are written here, so no stack trace, internal error text or
// credential can reach the model.
// The deadline signal fires when the agent run's time is up: a call that would
// start after it is not run, and running tools may use it to stop early.
export const executeToolCall = async (
    registry: ToolRegistry,
    call: LlmToolCall,
    deadline: AbortSignal = NEVER_ABORTED,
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

    if (deadline.aborted) {
        return answer({
            error: { code: 'execution_failed', message: 'Not run: the request ran out of time.' },
        })
    }

    try {
        const validation = await tool.validate(call.arguments)
        if (!validation.success) {
            return answer({ error: { code: 'invalid_arguments', message: validation.message } })
        }
        return answer({ result: await validation.execute(deadline) })
    } catch (error) {
        // A local tool's arguments are validated by LangChain when it runs. The
        // message lists the schema errors only, never the arguments themselves.
        if (error instanceof ToolInputParsingException) {
            return answer({ error: { code: 'invalid_arguments', message: error.message } })
        }
        const message = error instanceof ToolError ? error.message : 'The tool failed unexpectedly.'
        return answer({ error: { code: 'execution_failed', message } })
    }
}

// One after another, in the order the model asked for them. Results keep that order.
// onResult runs after each call, e.g. for logging. The duration is passed separately
// because results are sent to the model.
export const executeToolCalls = async (
    registry: ToolRegistry,
    calls: readonly LlmToolCall[],
    onResult?: (result: LlmToolResult, durationMs: number) => void,
    deadline: AbortSignal = NEVER_ABORTED,
): Promise<LlmToolResult[]> => {
    const results: LlmToolResult[] = []
    for (const call of calls) {
        const startedAt = performance.now()
        const result = await executeToolCall(registry, call, deadline)
        onResult?.(result, Math.round(performance.now() - startedAt))
        results.push(result)
    }
    return results
}
