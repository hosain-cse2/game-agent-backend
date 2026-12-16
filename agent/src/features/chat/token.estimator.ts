import type { LlmMessage } from '../../integrations/llm/llm.types'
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
