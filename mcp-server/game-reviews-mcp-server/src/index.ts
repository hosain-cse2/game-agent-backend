import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createServer } from './server.js'

// stdout carries MCP protocol messages only, so diagnostics go to stderr
// (console.error). The process exits when the client closes stdin.
serveStdio(createServer, {
    onerror: (error) => console.error('game-reviews-mcp-server error:', error),
})
console.error('game-reviews-mcp-server running on stdio')
