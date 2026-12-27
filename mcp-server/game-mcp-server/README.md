# game-mcp-server

An MCP server that exposes gaming-related tools to MCP clients over stdio. It is an independent Node.js project: it has its own dependencies, configuration, tests and documentation, and the GameAgent backend starts it as a child process when `GAME_MCP_SERVER_PATH` is set (see the backend README, _MCP integration_).

It currently has one tool, `searchGames`, which searches a **static sample catalogue** of 300 games in 20 genres.

## Technology stack

| Area       | Choice                                                                  |
| ---------- | ----------------------------------------------------------------------- |
| Runtime    | Node.js 22.12+, TypeScript (ES modules)                                 |
| MCP        | Official TypeScript MCP SDK v2 (`@modelcontextprotocol/server`), stdio  |
| Validation | Zod 4 (input and output schemas, validated by the SDK)                  |
| Testing    | Vitest; integration tests use the SDK's `@modelcontextprotocol/client`  |
| Quality    | ESLint (type-aware), Prettier, TypeScript; same conventions as `agent/` |

## Project structure

```text
game-mcp-server/
├── src/
│   ├── index.ts                  # Entry point: serves the MCP server over stdio
│   ├── server.ts                 # createServer(): McpServer with its tools registered
│   ├── server.test.ts            # Integration tests: SDK client ↔ server, in memory
│   ├── data/
│   │   ├── games.ts              # Static sample catalogue (300 games, 20 genres)
│   │   └── games.test.ts         # Catalogue checks: size, genres, unique ids, prices
│   └── tools/
│       ├── search-games.ts       # Schemas and search logic (no MCP SDK)
│       └── search-games.test.ts  # Unit tests
├── eslint.config.mjs
├── package.json
├── tsconfig.json                 # Type checking (includes tests)
└── tsconfig.build.json           # Build (excludes tests)
```

`index.ts` only starts the transport. `server.ts` creates the server and registers tools, so tests can connect to it without a process. Tool logic in `tools/` doesn't depend on the SDK. A new tool is a new file in `tools/` plus one `registerTool()` call in `server.ts`.

stdout carries MCP protocol messages only. Diagnostics go to stderr.

## Tools

### `searchGames`

Search a sample game catalogue by genre and return matching games with sample prices.

**Input**

| Field   | Type    | Rules                                                                                    |
| ------- | ------- | ---------------------------------------------------------------------------------------- |
| `genre` | string  | Required. Trimmed, then must not be empty. Case-insensitive. One of the 20 genres below. |
| `limit` | integer | Required. 1 to 10.                                                                       |

**Output** (`structuredContent`, also returned as JSON text in `content`):

```ts
{
    games: {
        id: string
        name: string
        genre: string
        price: number
        currency: 'EUR'
    }
    ;[]
}
```

Games keep the catalogue's order. No match is a successful call with `{ "games": [] }`. Invalid arguments return a tool result with `isError: true` and a validation message.

**Example call** `{ "genre": "rpg", "limit": 2 }`:

```json
{
    "content": [{ "type": "text", "text": "{\"games\":[...same as structuredContent...]}" }],
    "structuredContent": {
        "games": [
            {
                "id": "baldurs-gate-3",
                "name": "Baldur's Gate 3",
                "genre": "RPG",
                "price": 59.99,
                "currency": "EUR"
            },
            {
                "id": "the-witcher-3",
                "name": "The Witcher 3",
                "genre": "RPG",
                "price": 29.99,
                "currency": "EUR"
            }
        ]
    }
}
```

**Invalid call** `{ "genre": "RPG", "limit": 20 }`:

```json
{
    "content": [
        {
            "type": "text",
            "text": "Input validation error: Invalid arguments for tool searchGames: limit: Too big: expected number to be <=10"
        }
    ],
    "isError": true
}
```

## Sample data

The catalogue has **300 games in 20 genres, 15 per genre**. Each game has exactly one genre:

| Genres                                                            |
| ----------------------------------------------------------------- |
| RPG, Action, Adventure, Shooter, Strategy, Simulation, Sports     |
| Racing, Puzzle, Platformer, Fighting, Horror, Roguelike, Survival |
| Sandbox, Stealth, Rhythm, Metroidvania, Visual Novel, Party       |

The games are real titles; the full list is in `src/data/games.ts`, grouped by genre. Ids are derived from the names (`"Baldur's Gate 3"` → `baldurs-gate-3`). The tool's `genre` description lists every genre, so the model knows which values match.

The prices are **sample values for learning purposes, not verified or live market prices**. The catalogue is fixed in code: exact genre matches only (no partial matches or synonyms), no database and no external API.

## Commands

Run from `mcp-server/game-mcp-server/`:

```bash
npm install            # install dependencies
npm run build          # compile to dist/
npm start              # run the server on stdio (node dist/index.js)
npm test               # unit and integration tests (Vitest)
npm run typecheck
npm run lint
npm run format:check
```

`npm start` prints `game-mcp-server running on stdio` to stderr and then waits for an MCP client on stdin. It isn't meant to be used by typing into it; use a client such as MCP Inspector. It exits when stdin closes (Ctrl+D or Ctrl+C).

## Testing with MCP Inspector

[MCP Inspector](https://github.com/modelcontextprotocol/inspector) is the official MCP testing tool. It starts the server itself over stdio, so build first: `npm run build`.

The latest Inspector needs Node.js 22.23.4 or newer. On older Node 22 versions, use `@modelcontextprotocol/inspector@2.13.0`, as in the commands below; with a newer Node, drop `@2.13.0`.

**Web UI:**

```bash
npx @modelcontextprotocol/inspector@2.13.0 node dist/index.js
```

This opens the Inspector in the browser with the server's command filled in. Connect, list the tools, select `searchGames`, enter a genre and limit, and run it. The result shows both `content` and `structuredContent`. Try `limit: 20` or an empty genre to see a validation error (`isError: true`).

**CLI:**

```bash
# Discover tools
npx @modelcontextprotocol/inspector@2.13.0 --cli node dist/index.js --method tools/list

# Call searchGames
npx @modelcontextprotocol/inspector@2.13.0 --cli node dist/index.js \
  --method tools/call --tool-name searchGames --tool-arg genre=rpg limit=2

# Invalid arguments (limit above 10)
npx @modelcontextprotocol/inspector@2.13.0 --cli node dist/index.js \
  --method tools/call --tool-name searchGames --tool-arg genre=RPG limit=20
```

The CLI prints the JSON result. For the invalid call it also prints a `tool_is_error` line, because the tool returned `isError: true`.

## Limitations

- Sample data only (see above); prices are not real.
- One tool and stdio only: no HTTP transport, resources, prompts or authentication.
