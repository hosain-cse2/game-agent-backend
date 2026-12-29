import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { LlmMessage } from '../../integrations/llm/llm.types'
import { DEFAULT_CONTEXT_CONFIG } from './context.config'
import {
    estimateInferenceMessageTokens,
    estimateToolDefinitionsTokens,
    estimateMessageTokens,
    estimateTextTokens,
} from './token.estimator'

// Defaults: 3 characters per token, 4 tokens of overhead per message.
const config = DEFAULT_CONTEXT_CONFIG
const user = (content: string): LlmMessage => ({ role: 'user', content })
const assistant = (content: string): LlmMessage => ({ role: 'assistant', content })

describe('token estimator', () => {
    it('counts only the overhead for empty content', () => {
        assert.equal(estimateTextTokens('', config), 4)
        assert.equal(estimateMessageTokens(user(''), config), 4)
    })

    it('estimates normal content as ceil(length / ratio) + overhead', () => {
        assert.equal(estimateTextTokens('Recommend an RPG', config), 6 + 4) // 16 chars
        assert.equal(estimateTextTokens('abcdef', config), 2 + 4)
    })

    it('rounds partial tokens up', () => {
        assert.equal(estimateTextTokens('a', config), 1 + 4)
        assert.equal(estimateTextTokens('abc', config), 1 + 4)
        assert.equal(estimateTextTokens('abcd', config), 2 + 4)
    })

    it('counts UTF-16 code units, so emoji and other astral characters count as 2', () => {
        assert.equal('🎮'.length, 2)
        assert.equal(estimateTextTokens('🎮', config), 1 + 4)
        assert.equal(estimateTextTokens('🎮🎮', config), 2 + 4) // 4 code units
        assert.equal(estimateTextTokens('ゲーム', config), 1 + 4) // 3 BMP characters
        assert.equal(estimateTextTokens('é', config), 1 + 4)
    })

    it('ignores the role: both roles cost the same', () => {
        assert.equal(
            estimateMessageTokens(user('same text'), config),
            estimateMessageTokens(assistant('same text'), config),
        )
    })

    it('uses a custom ratio and overhead', () => {
        const custom = { charactersPerToken: 4, messageOverheadTokens: 0 }
        assert.equal(estimateTextTokens('abcdefgh', custom), 2)
        assert.equal(estimateTextTokens('abcdefghi', custom), 3)
        assert.equal(
            estimateTextTokens('ab', { charactersPerToken: 0.5, messageOverheadTokens: 10 }),
            14,
        )
    })

    it('estimates tool definitions together, and nothing without tools', () => {
        const tools = [{ name: 'a', description: 'b', parameters: {} }]
        const length = JSON.stringify(tools).length
        assert.equal(estimateToolDefinitionsTokens(tools, config), Math.ceil(length / 3) + 4)
        assert.equal(estimateToolDefinitionsTokens([], config), 0)
    })

    it('estimates tool result messages from their whole serialized form, text messages as before', () => {
        const toolMessage = {
            role: 'tool' as const,
            results: [{ toolCallId: '1', name: 'a', output: { result: 'ok' } }],
        }
        const length = JSON.stringify(toolMessage).length
        assert.equal(estimateInferenceMessageTokens(toolMessage, config), Math.ceil(length / 3) + 4)
        assert.equal(
            estimateInferenceMessageTokens(user('abc'), config),
            estimateMessageTokens(user('abc'), config),
        )
    })

    it('estimates tool call messages without their opaque providerState', () => {
        const toolCallMessage = {
            role: 'assistant' as const,
            parts: [
                { type: 'text' as const, text: 'Searching' },
                { type: 'tool_call' as const, toolCall: { id: '1', name: 'a', arguments: {} } },
            ],
        }
        const withProviderState = {
            ...toolCallMessage,
            providerState: { thoughtSignatures: ['x'.repeat(3000)] },
        }
        // role and parts still count; only providerState is left out.
        const length = JSON.stringify(toolCallMessage).length
        assert.equal(
            estimateInferenceMessageTokens(withProviderState, config),
            Math.ceil(length / 3) + 4,
        )
    })
})
