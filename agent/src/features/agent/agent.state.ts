import { StateSchema } from '@langchain/langgraph'
import { z } from 'zod'
import type { LlmInferenceMessage, LlmMessage } from '../../integrations/llm/llm.types'
import type { AgentResult, AgentStopReason, InferenceMetrics } from './agent.executor'

// The request-scoped state of one agent run in the LangGraph graph (Stage 10).
// Every field uses plain replacement: a node returns the new value.
//
// z.custom<T>() only types a field; it validates nothing and passes the value
// through unchanged. That is deliberate: LangGraph replaces every input and node
// update with its schema's parse result, and a z.object() schema would copy each
// message and drop unknown keys such as providerState (Gemini's thought
// signatures). The values are produced by typed code, never by a client.
export const agentGraphState = new StateSchema({
    // The stored conversation (complete turns). Never modified.
    history: z.custom<readonly LlmMessage[]>(),
    userMessage: z.custom<LlmMessage>(),
    // This run's tool-call messages and their result messages, in order, with
    // each tool-call message exactly as the provider returned it. The pending
    // calls are getToolCalls() of the last message, when it is a tool call.
    continuation: z.custom<readonly LlmInferenceMessage[]>(),
    // One entry per inference. Executed tool calls and usage are derived from it.
    perInference: z.custom<readonly InferenceMetrics[]>(),
    // Why the next inference must answer (tool choice 'none'), set by a rejected
    // batch, and why the latest one had to; undefined while the model may still
    // call tools. The final stop reason is forcedBy ?? 'final_answer'.
    forcedBy: z.custom<Exclude<AgentStopReason, 'final_answer'>>().optional(),
    // The final inference's response and selected context, set together when
    // the run ends; routing ends the graph once it is set.
    answer: z.custom<Pick<AgentResult, 'final' | 'selected'>>().optional(),
})
