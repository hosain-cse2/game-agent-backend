import type {
    LlmInferenceMessage,
    LlmMessage,
    LlmToolDefinition,
} from '../../integrations/llm/llm.types'
import type { ContextConfig } from './context.config'

// A local, approximate token count: no tokenizer and no API call. It decides
// what is sent; the provider's reported usage stays the only actual count.
type EstimationConfig = Pick<ContextConfig, 'charactersPerToken' | 'messageOverheadTokens'>

// Estimated tokens for one piece of text sent as its own message (a chat message
// or the system prompt). string.length counts UTF-16 code units, so an emoji
// usually counts as 2 characters.
export const estimateTextTokens = (text: string, config: EstimationConfig): number =>
    Math.ceil(text.length / config.charactersPerToken) + config.messageOverheadTokens

export const estimateMessageTokens = (message: LlmMessage, config: EstimationConfig): number =>
    estimateTextTokens(message.content, config)

// Tool definitions are sent with every request that offers tools, so they are
// estimated together, serialized as one piece of text.
export const estimateToolDefinitionsTokens = (
    tools: readonly LlmToolDefinition[],
    config: EstimationConfig,
): number => (tools.length === 0 ? 0 : estimateTextTokens(JSON.stringify(tools), config))

// Tool calls and results are estimated from their serialized message. A tool
// call's opaque providerState (such as Gemini's thought signatures) is left out:
// it is still sent unchanged, but counted as text it added ~550 estimated tokens
// per tool round while Gemini reported far fewer actual input tokens.
export const estimateInferenceMessageTokens = (
    message: LlmInferenceMessage,
    config: EstimationConfig,
): number => {
    if ('content' in message) return estimateMessageTokens(message, config)
    if (message.role === 'tool') return estimateTextTokens(JSON.stringify(message), config)
    const { providerState: _opaqueProviderState, ...estimatedFields } = message
    return estimateTextTokens(JSON.stringify(estimatedFields), config)
}
