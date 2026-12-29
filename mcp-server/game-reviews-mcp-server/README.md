# game-reviews-mcp-server

An MCP server that exposes **fictional sample game reviews** to MCP clients over stdio. It is an independent Node.js project with its own dependencies, configuration, tests and documentation. It doesn't depend on the GameAgent backend or on `game-mcp-server` at runtime.

It has one tool, `getGameReviews`, which returns sample ratings, pros, cons and a summary for up to 10 games. The game names match the `game-mcp-server` catalogue exactly, so a client can search games with one server and get their reviews from the other.

GameAgent connects to it when `GAME_REVIEWS_MCP_SERVER_PATH` is set (Stage 9.5.3; see the backend README, _MCP integration_).

## Technology stack

The same as `game-mcp-server`, with the same dependency versions:

| Area       | Choice                                                                  |
| ---------- | ----------------------------------------------------------------------- |
| Runtime    | Node.js 22.12+, TypeScript (ES modules)                                 |
| MCP        | Official TypeScript MCP SDK v2 (`@modelcontextprotocol/server`), stdio  |
| Validation | Zod 4 (input and output schemas, validated by the SDK)                  |
| Testing    | Vitest; integration tests use the SDK's `@modelcontextprotocol/client`  |
| Quality    | ESLint (type-aware), Prettier, TypeScript; same conventions as `agent/` |

## Project structure

```text
game-reviews-mcp-server/
├── src/
│   ├── index.ts                     # Entry point: serves the MCP server over stdio
│   ├── server.ts                    # createServer(): McpServer with getGameReviews registered
│   ├── server.test.ts               # Integration tests: SDK client ↔ server, in memory
│   ├── data/
│   │   ├── reviews.ts               # Fictional sample reviews (24 games)
│   │   └── reviews.test.ts          # Data checks: size, unique names, ratings, schema
│   └── tools/
│       ├── get-game-reviews.ts      # Schemas and lookup logic (no MCP SDK)
│       └── get-game-reviews.test.ts # Unit tests
├── eslint.config.mjs
├── package.json
├── tsconfig.json                    # Type checking (includes tests)
└── tsconfig.build.json              # Build (excludes tests)
```

As in `game-mcp-server`: `index.ts` only starts the transport, `server.ts` registers the tool (so tests connect without a process), and the tool logic in `tools/` doesn't depend on the SDK. stdout carries MCP protocol messages only; diagnostics go to stderr.

## Tools

### `getGameReviews`

Get fictional sample ratings (0 to 10) and review summaries for one or more games by exact name. The description sent to the model says the reviews are demo data, not real or verified reviews, that it should say so, and that it must never attribute them to critics, players or review sites.

**Input**

| Field       | Type     | Rules                                                                            |
| ----------- | -------- | -------------------------------------------------------------------------------- |
| `gameNames` | string[] | Required. 1 to 10 names. Each is trimmed, then must be 1 to 100 characters long. |

- **Matching:** exact name, case-insensitive (`"the witcher 3"` finds `The Witcher 3`). No partial matches: `"Witcher 3"` is not found.
- **Duplicates:** names that differ only in case or surrounding whitespace count once. The first spelling is used.
- **Unknown games:** listed in `notFound`. No review is ever invented for them, and they are not an error.

**Output** (`structuredContent`, also returned as JSON text in `content`):

```ts
{
    reviews: {
        gameName: string // the catalogue spelling
        rating: number // fictional sample rating, 0 to 10
        pros: string[]
        cons: string[]
        summary: string
    }[] // one per found game, in request order
    notFound: string[] // requested names without a review, in request order
}
```

Invalid arguments return a tool result with `isError: true` and a validation message.

**Example call** `{ "gameNames": ["Baldur's Gate 3", "the witcher 3", "Unknown Game", "baldur's gate 3"] }`:

```json
{
    "content": [{ "type": "text", "text": "{\"reviews\":[...same as structuredContent...]}" }],
    "structuredContent": {
        "reviews": [
            {
                "gameName": "Baldur's Gate 3",
                "rating": 9.5,
                "pros": ["Storytelling", "Character customization", "Meaningful choices"],
                "cons": ["Complex combat mechanics", "Long playtime"],
                "summary": "A story-driven RPG with extensive player choices."
            },
            {
                "gameName": "The Witcher 3",
                "rating": 9.3,
                "pros": ["Memorable side quests", "Large open world", "Strong characters"],
                "cons": ["Clunky early combat"],
                "summary": "An open-world RPG known for its quests and characters."
            }
        ],
        "notFound": ["Unknown Game"]
    }
}
```

**Invalid call** `{ "gameNames": [] }`:

```json
{
    "content": [
        {
            "type": "text",
            "text": "Input validation error: Invalid arguments for tool getGameReviews: gameNames: Too small: expected array to have >=1 items"
        }
    ],
    "isError": true
}
```

## Sample data

**24 games** from the `game-mcp-server` catalogue, with exactly the same names:

| Genre        | Games                                                                               |
| ------------ | ----------------------------------------------------------------------------------- |
| RPG          | Baldur's Gate 3, The Witcher 3, Skyrim, Elden Ring, Disco Elysium                   |
| Puzzle       | Portal 2, The Witness, Tetris Effect: Connected, Baba Is You, The Talos Principle 2 |
| Roguelike    | Hades, Slay the Spire, Balatro                                                      |
| Strategy     | Civilization VI, XCOM 2, Into the Breach                                            |
| Adventure    | Outer Wilds, Return of the Obra Dinn                                                |
| Horror       | Resident Evil 4, Alien: Isolation                                                   |
| Action       | God of War, Sekiro: Shadows Die Twice                                               |
| Platformer   | Celeste                                                                             |
| Metroidvania | Hollow Knight                                                                       |

The ratings, pros, cons and summaries are **fictional sample data written for this learning project**. They are not verified ratings or quotes from any real review platform. The data is fixed in code: no database and no external API.

The servers don't share code, so nothing enforces that the names stay in sync. If a game is renamed in `game-mcp-server`, rename it here too.

## Commands

Run from `mcp-server/game-reviews-mcp-server/`:

```bash
npm install            # install dependencies
npm run build          # compile to dist/
npm start              # run the server on stdio (node dist/index.js)
npm test               # unit and integration tests (Vitest)
npm run typecheck
npm run lint
npm run format:check
```

`npm start` prints `game-reviews-mcp-server running on stdio` to stderr and waits for an MCP client on stdin. It exits when stdin closes.

## Testing with MCP Inspector

Build first (`npm run build`). As for `game-mcp-server`, use `@modelcontextprotocol/inspector@2.13.0` on Node.js older than 22.23.4:

```bash
# Discover tools
npx @modelcontextprotocol/inspector@2.13.0 --cli node dist/index.js --method tools/list

# Call getGameReviews (JSON arrays are passed as a JSON string)
npx @modelcontextprotocol/inspector@2.13.0 --cli node dist/index.js \
  --method tools/call --tool-name getGameReviews --tool-arg 'gameNames=["Hades","Portal 2"]'

# Web UI
npx @modelcontextprotocol/inspector@2.13.0 node dist/index.js
```

## Limitations

- Fictional sample data only (see above), for 24 of the catalogue's 300 games.
- Exact names only: no fuzzy matching, aliases or ids.
- One tool and stdio only: no HTTP transport, resources, prompts or authentication.
