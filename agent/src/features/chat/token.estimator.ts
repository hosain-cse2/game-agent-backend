import type {
    LlmInferenceMessage,
    LlmMessage,
    LlmOutputFormat,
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

// A JSON schema is sent along with the prompt, so it is estimated as one more piece
// of text, serialized as it is sent. Free-form text adds nothing.
export const estimateOutputFormatTokens = (
    format: LlmOutputFormat,
    config: EstimationConfig,
): number =>
    format.type === 'json' ? estimateTextTokens(JSON.stringify(format.schema), config) : 0

// Tool definitions are sent with every request that offers tools, so they are
// estimated together, serialized as one piece of text.
export const estimateToolDefinitionsTokens = (
    tools: readonly LlmToolDefinition[],
    config: EstimationConfig,
): number => (tools.length === 0 ? 0 : estimateTextTokens(JSON.stringify(tools), config))

// Tool calls and results are estimated from their whole serialized message,
// including opaque provider state (such as thought signatures). That repeats
// some content, so the estimate errs on the high side.
export const estimateInferenceMessageTokens = (
    message: LlmInferenceMessage,
    config: EstimationConfig,
): number =>
    'content' in message
        ? estimateMessageTokens(message, config)
        : estimateTextTokens(JSON.stringify(message), config)
