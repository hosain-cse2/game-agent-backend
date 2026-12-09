# GameAgent — Backend

> A learning-first agentic AI backend for intelligent game discovery and personalized gaming assistance.

**Status:** Early development | **Architecture:** Modular monolith + separate MCP server | **Language:** TypeScript

## 1. Project vision

GameAgent is a conversational gaming assistant that helps users discover games, explore game details, find upcoming releases, maintain a watchlist and receive personalized recommendations using real game data.

The primary objective is to understand agentic AI architecture by building its fundamental components manually before adopting higher-level AI frameworks. A working product is important, but understanding the architecture, trade-offs and reliability mechanisms is equally important.

The initial target is a small end-to-end prototype within one week of focused learning. Advanced features are incremental goals, not prerequisites for the first release.

## 2. Learning objectives

- Direct LLM integration: prompts, messages, tokens, context windows and inference.
- Structured outputs and runtime schema validation.
- Converting probabilistic model outputs into predictable, deterministic application behavior.
- Manual tool calling and Agent Loop orchestration.
- MCP clients, servers, tool discovery and execution.
- Persistent conversation history and personalized memory.
- Retrieval-augmented generation (RAG), embeddings and semantic search.
- Conversational UI integration and structured UI responses.
- Reliability, testing, security, observability, deployment and CI/CD.

Implement a small manual version of each core AI mechanism before introducing abstractions such as LangChain, LangGraph or Spring AI. Framework evaluation is a later learning exercise, not an initial dependency.

## 3. Repository boundaries

GameAgent consists of two Git repositories:

| Repository            | Responsibility                                                                         |
| --------------------- | -------------------------------------------------------------------------------------- |
| `game-agent-frontend` | React conversational UI, game cards, watchlist and client-side state                   |
| `game-agent-backend`  | HTTP API, AI orchestration, business logic, persistence, MCP server and infrastructure |

The frontend and backend must be independently releasable. The Agent application and MCP server live in the same backend repository but are intended to be independently runnable and deployable. Avoid additional microservices until there is a concrete need.

## 4. Target architecture

```mermaid
flowchart TD
    UI[React frontend] -->|HTTP JSON; streaming later| API[Express API]
    API --> CHAT[Chat service]
    CHAT --> AGENT[Agent orchestration]
    AGENT <-->|Messages and tool requests| LLM[LlmProvider → Gemini API]
    AGENT --> VALID[Validation and execution policy]
    VALID --> TOOLS[Tool registry / MCP client]
    TOOLS <-->|MCP| MCP[Game MCP server]
    MCP --> GAME[External game data API]
    AGENT --> MEMORY[Memory service]
    AGENT --> RAG[RAG service]
    MEMORY --> DB[(Persistent storage)]
    RAG --> VECTOR[(Vector storage)]
    AGENT --> OUTPUT[Validated response]
    OUTPUT --> API
```

This diagram describes the target architecture, not the current implementation. The backend controls execution; the LLM proposes responses and tool calls. MCP is a protocol for accessing capabilities, not the agent itself.

## 5. Technology stack

| Area                 | Choice / direction                                                                                              |
| -------------------- | --------------------------------------------------------------------------------------------------------------- |
| Runtime and language | Node.js, TypeScript                                                                                             |
| HTTP API             | Express                                                                                                         |
| LLM                  | Google Gemini API (`generateContent`) via native `fetch`, behind a provider-independent `LlmProvider` interface |
| Runtime validation   | Zod (environment configuration, request bodies and Gemini responses)                                            |
| CORS                 | `cors` middleware, origin from `CORS_ORIGIN`                                                                    |
| MCP                  | Official TypeScript MCP SDK (planned)                                                                           |
| Persistence          | PostgreSQL proposed; finalize when needed                                                                       |
| Vector storage       | pgvector proposed; finalize with RAG implementation                                                             |
| Embeddings           | Provider/model to be selected separately                                                                        |
| Game data            | Real external game API; provider not yet selected                                                               |
| Quality              | ESLint, type-aware linting, Prettier, TypeScript                                                                |
| Testing              | Node's built-in `node:test`, run through `tsx`                                                                  |
| Infrastructure       | Docker and GitHub Actions planned; deployment target undecided                                                  |

Gemini is the current provider, not a permanent choice: features depend only on `LlmProvider`, so another provider can replace it by implementing that interface and changing one line in `index.ts`. Do not assume an AI coding-assistant subscription provides application API credits; application credentials and billing are separate. Keep provider credentials exclusively on the backend.

## 6. Current repository structure

```text
game-agent-backend/
├── .githooks/
│   └── pre-push                  # Runs lint and format checks before every push
├── .github/
│   └── workflows/
├── agent/
│   ├── src/
│   │   ├── config/
│   │   │   ├── env.ts            # Validates environment variables at startup
│   │   │   └── env.test.ts
│   │   ├── core/
│   │   │   └── errors/
│   │   │       ├── error-handler.ts  # 404 handler and central error handler
│   │   │       └── http-error.ts     # HttpError: expected client errors (404, 409)
│   │   ├── features/
│   │   │   └── chat/
│   │   │       ├── chat.routes.ts      # createChatRouter(chatService): POST /api/chat
│   │   │       ├── chat.controller.ts  # createPostChat(chatService): validates, replies
│   │   │       ├── chat.service.ts     # createChatService(): history, LLM call, in-flight guard
│   │   │       ├── chat.service.test.ts
│   │   │       ├── conversation.store.ts  # createConversationStore(): in-memory Map
│   │   │       ├── conversation.store.test.ts
│   │   │       ├── conversation.usage.ts  # addTurnUsage(): cumulative token usage (pure)
│   │   │       ├── conversation.usage.test.ts
│   │   │       ├── chat.schema.ts      # Zod request schema
│   │   │       └── chat.types.ts       # Request and response types
│   │   ├── integrations/
│   │   │   └── llm/
│   │   │       ├── llm.types.ts        # Provider-independent contracts (LlmProvider, ...)
│   │   │       ├── llm.errors.ts       # LlmError: sanitized, classified LLM failures
│   │   │       └── gemini/
│   │   │           ├── gemini.provider.ts       # createGeminiProvider(): LlmProvider
│   │   │           ├── gemini.provider.test.ts
│   │   │           └── gemini.schema.ts         # Gemini request types, Zod response schema
│   │   ├── app.ts                # createApp(config): middleware, routes, error handling
│   │   ├── app.test.ts           # HTTP tests for the API
│   │   └── index.ts              # Composition root: config, provider, server
│   ├── experiments/              # Local learning scripts; ignored by Git, ESLint and Prettier
│   ├── .env.example
│   ├── .prettierignore
│   ├── .prettierrc
│   ├── eslint.config.mjs
│   ├── package.json
│   ├── package-lock.json
│   ├── tsconfig.json             # Used by type checking, linting and tests
│   └── tsconfig.build.json       # Production build; excludes test files
├── docs/
├── infrastructure/
├── mcp-server/
├── .gitignore
└── README.md
```

Implemented: validated environment configuration, CORS, centralized error handling, `GET /health` and `POST /api/chat` answered by the Gemini API through the `LlmProvider` abstraction, with multi-turn conversations kept in memory. The MCP server and all other target modules below are still placeholders. Do not treat planned modules as implemented.

### LLM integration

```text
index.ts → createApp() → createChatRouter() → createPostChat() → createChatService() ─→ LlmProvider
   │                                                                     │                  ▲
   │                                                                     └→ ConversationStore
   ├─ createGeminiProvider() ───────────────────────────────────────────────────────────────┘
   └─ createConversationStore()   (both created once in index.ts and injected)
```

- **Functional-first architecture.** Components are created by factory functions, and dependencies are passed in manually (no DI framework) and kept in closures. Classes are used only where they add something, such as `LlmError` and `HttpError` for `instanceof` checks.
- **Dependency inversion.** `features/chat` depends on the `LlmProvider` type only. `index.ts` is the composition root and the only file that knows Gemini is in use. Tests pass a fake provider.
- **Current behavior.** One LLM request per user message, containing a fixed GameAgent system prompt and the **whole conversation so far** plus the new message, with `temperature: 1`, `maxOutputTokens: 1024`, a 45-second timeout covering the whole exchange, no retries and no streaming.
- **The provider is stateless.** `LlmProvider.generate()` receives the full ordered message list on every call and knows nothing about conversation IDs or storage.
- **Gemini responses are untrusted.** The provider checks the HTTP status, then validates the body with Zod (`safeParse`), takes the first candidate, requires `finishReason: STOP`, removes thought parts and rejects empty text. Token usage is mapped to the provider-independent `TokenUsage` (see [Token accounting](#token-accounting)); `modelVersion` falls back to the configured model.
- **Failures** become an `LlmError` carrying only sanitized diagnostics (kind, upstream status, retryable flag, provider reason code). Raw provider messages and response bodies are never stored, logged or returned.

### Conversation state

The backend owns conversation history. The client sends only its latest message and, after the first reply, the `conversationId` the server returned.

- **Store.** `createConversationStore()` keeps conversations (`{ id, messages, usage }`, oldest message first) in a `Map` inside a closure. One store is created in `index.ts` and lives as long as the process; tests create their own. Stored conversations are frozen copies, so callers can't change history by accident.
- **Turns are saved only after success.** The service sends the stored history plus the new user message to the LLM, and saves the user message and the reply together only when the LLM call succeeds. A failed call changes nothing, and a failed first message creates no conversation.
- **Concurrent requests.** While a conversation waits for a reply, another message to it gets `409`. Different conversations run concurrently. The guard is a `Set` in the service and is always released (`try`/`finally`).
- **Temporary limitations (learning stage).** Conversations live in memory only: they are lost when the backend restarts, are not shared between processes, and the concurrency guard covers a single process. History grows without limit and is sent in full every time (no token budget, truncation or summarization yet). There is no authentication, so anyone who knows a conversation ID can continue that conversation.

### Token accounting

Observational token accounting, added in Stage 4C.4. It is not billing data and has no effect on behavior: nothing is trimmed, limited or priced yet.

- **Per inference.** `LlmResponse.usage` is an optional `TokenUsage` (`inputTokens`, `outputTokens`, `totalTokens`). The Gemini provider maps `promptTokenCount → inputTokens`, `candidatesTokenCount → outputTokens` and `totalTokenCount → totalTokens`. No Gemini field names leave `integrations/llm/gemini`.
- **The provider's total is kept as reported.** It is never computed as `inputTokens + outputTokens`: Gemini's total also includes other categories, such as thinking tokens (`thoughtsTokenCount`), so it can be larger.
- **Unknown is not zero.** Each count must be a non-negative integer. If `usageMetadata` is missing, or any of the three counts is missing or invalid, usage is `undefined` (unknown). Invalid usage never rejects an otherwise valid answer; the answer content itself is still validated strictly.
- **Per conversation.** Each conversation stores a frozen `ConversationUsage`: the summed `inputTokens`, `outputTokens` and `totalTokens` of turns that reported usage, plus `reportedTurns` and `unreportedTurns`. When `unreportedTurns > 0`, the totals are known to be incomplete. `addTurnUsage()` is a pure function; there is no token service.
- **Counted exactly once, only for saved turns.** A turn's usage is added in the same `update()` that saves the turn, after a successful reply and under the per-conversation in-flight guard. Failed calls, `409` rejections and failed first messages add nothing. The totals therefore describe **reported usage of successfully saved turns**, not actual billable consumption: a request that fails after Gemini processed it (for example `MAX_TOKENS` or a timeout) may still be billed but is not counted.
- **Not in the API.** Usage is not part of the `/api/chat` response.
- **Logging.** After each saved turn the service logs one `console.info('LLM usage', { conversationId, model, turn, conversation })` line, where `turn` is the turn's `TokenUsage` or `'unreported'` and `conversation` is the cumulative usage. It contains no message content and no keys, and only the first 8 characters of the conversation ID: enough to match log lines, while the full ID (which lets anyone continue the conversation) never reaches the logs. A logging failure is ignored, so it can never turn a saved turn into an error response.

#### Model limits

Verified for the configured model `gemini-3.5-flash-lite` (version `3.5-flash-lite-07-2026`) with the Gemini model metadata API (`GET https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite`) on 2026-12-07:

| Limit                                             | Value     | Set by                                                 |
| ------------------------------------------------- | --------- | ------------------------------------------------------ |
| Input token limit (context window for the prompt) | 1,048,576 | Model capacity (`inputTokenLimit`)                     |
| Output token limit                                | 65,536    | Model capacity (`outputTokenLimit`)                    |
| `maxOutputTokens`                                 | 1,024     | Application (`MAX_OUTPUT_TOKENS` in `chat.service.ts`) |

Model capacity is the most the model can accept or produce. `maxOutputTokens` is our own, much lower cap per reply, chosen to keep answers short and costs bounded; a reply that reaches it ends with `finishReason: MAX_TOKENS` and is rejected as incomplete (`502`). The model also supports thinking, and thinking tokens count towards the reported total. Limits differ between models and versions: re-check them when `GEMINI_MODEL` changes.

### Target Agent modules

| Module                    | Responsibility                                                  |
| ------------------------- | --------------------------------------------------------------- |
| `features/chat`           | Chat routes, controller, service and request/response contracts |
| `features/agent`          | Agent Loop, orchestration, prompts and execution state          |
| `features/conversations`  | Conversation persistence and history                            |
| `features/watchlist`      | Deterministic watchlist operations                              |
| `features/users`          | Identity and user ownership when introduced                     |
| `features/memory`         | Persistent user preferences and relevant context                |
| `features/rag`            | Document ingestion, retrieval and context augmentation          |
| `integrations/llm`        | Provider-specific LLM communication                             |
| `integrations/mcp`        | MCP client, discovery and tool invocation                       |
| `integrations/embeddings` | Embedding provider integration                                  |
| `core/validation`         | Shared validation utilities and execution safeguards            |
| `core/errors`             | Application errors and error handling                           |
| `core/reliability`        | Timeouts, bounded retries and fallbacks                         |
| `core/logging`            | Structured logging and diagnostics                              |
| `config`                  | Validated environment configuration                             |
| `database`                | Database connections and migrations when introduced             |

Keep feature-specific schemas and business logic within their owning feature. Create modules only when implementing them.

### Target MCP server

A separate Node.js application exposing game capabilities, initially such as `search_games`, `get_game_details` and `get_upcoming_releases`. These names are proposed, not implemented contracts.

The MCP server owns game-provider integration and tool input/output validation. It does not own LLM orchestration, conversation history or personalized memory. Choose the transport when implementing MCP: stdio is useful for local learning; Streamable HTTP is a candidate for independent network deployment.

## 7. Reliability and deterministic behavior

The LLM is a probabilistic component. Never assume that valid-looking model output is factually correct, authorized or safe to execute.

- Prefer provider-supported structured output or constrained generation where available; validate again at runtime.
- Treat external data as `unknown` until validated. TypeScript types do not validate runtime data.
- Validate tool names and arguments against an allowlisted registry and enforce business rules and authorization outside the model.
- Bound Agent Loop iterations, execution time and tool calls. Handle malformed responses, refusals and provider failures explicitly.
- Retry only suitable transient failures with bounded backoff; avoid repeating non-idempotent side effects blindly.
- Treat retrieved documents and tool results as untrusted data, not privileged instructions.
- Keep secrets out of logs, prompts, source control and frontend responses.
- Use deterministic application logic for watchlist changes and ownership checks; never rely solely on model decisions.

### Future considerations (documented, not implemented)

**Validation failures are not all client errors.** The error handler maps every `ZodError` to `400`, which is correct only for request validation. A failure validating LLM output, tool arguments or external API responses is not the client's fault and must not become `400`: handle it inside the agent (re-prompt, bounded retry, fallback) or report it as a server-side or upstream error. The Gemini provider already follows this rule: it validates with `safeParse` and throws `LlmError`, which maps to `502`/`503`/`504`. Apply the same rule to tool arguments and game APIs when they are introduced.

**Production logging needs redaction.** `LlmError` failures are logged as sanitized diagnostics only. Other unexpected errors are still logged with `console.error(err)`, which prints the whole error object; errors from HTTP clients and provider SDKs can include request headers, API keys, prompts and user messages. Before production, introduce structured logging with redaction of sensitive fields (for example `authorization`, `x-api-key`, cookies and provider credentials), and decide deliberately whether user message content may be logged at all.

## 8. Implementation roadmap

| Stage | Deliverable                                                                                                                             | Status                                                 |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 1     | Express, TypeScript, linting, formatting, health endpoint                                                                               | Done                                                   |
| 2     | Environment validation, error handling, frontend/backend chat round trip                                                                | Done (2A backend, 2B frontend)                         |
| 3     | Direct single-turn LLM integration (Gemini API behind `LlmProvider`)                                                                    | Done                                                   |
| 4     | **Conversation State and Context Management** (4A–4F below)                                                                             | In progress                                            |
| 4A    | Multi-turn LLM communication: the full ordered history is sent to the stateless `LlmProvider`                                           | Backend done; frontend integration pending             |
| 4B    | Conversation state and persistence: server-owned history keyed by `conversationId`, in-memory store, per-conversation concurrency guard | Backend done (in memory); frontend integration pending |
| 4C    | Tokens and context windows: provider-independent token accounting, cumulative per-conversation usage, verified model limits             | Done (backend)                                         |
| 4D    | Context engineering                                                                                                                     | Planned                                                |
| 4E    | Reliability and deterministic control                                                                                                   | Planned                                                |
| 4F    | Framework comparison and verification                                                                                                   | Planned                                                |
| 5     | Structured outputs and deterministic validation, with error handling and bounded retries                                                | Planned                                                |
| 6     | Manual tool calling with a small tool registry                                                                                          | Planned                                                |
| 7     | Manual Agent Loop with termination and execution limits                                                                                 | Planned                                                |
| 8     | Separate MCP server, discovery and real game data                                                                                       | Planned                                                |
| 9     | Persistent storage, watchlist, durable conversation history and user memory                                                             | Planned                                                |
| 10    | One minimal RAG ingestion and retrieval flow                                                                                            | Planned                                                |
| 11    | Personalized agent combining tools, memory and RAG                                                                                      | Planned                                                |
| 12    | Testing, Docker, CI/CD and deployment hardening                                                                                         | Planned; test incrementally throughout                 |
| 13    | Compare/refactor using AI frameworks                                                                                                    | Later                                                  |

The first milestone, `React → POST /api/chat → Express → JSON response → React`, is complete. Stage 3 replaced the temporary echo with Gemini-generated text without changing the API contract. Stages 4A + 4B add multi-turn conversations on the backend; the response gained a `conversationId` field. Real game data arrives with the MCP server.

## 9. API and frontend coordination

### `GET /health`

Returns `200` with `{ "status": "ok" }`.

### `POST /api/chat`

Request (JSON, at most 32kb):

```json
{ "message": "Recommend an RPG game" }
```

To continue a conversation, also send the `conversationId` from an earlier response:

```json
{
  "conversationId": "9b2f6c1e-3d4a-4f8b-a1c2-5e6d7f8a9b0c",
  "message": "Something shorter?"
}
```

`message` is required. It must be a string, is trimmed, and must be 1–4000 characters after trimming. `conversationId` is optional and must be a UUID. Without it, a new conversation starts. With an unknown one, the request fails with `404`: the server never silently starts a replacement, because the client would lose its context unnoticed. Conversations are lost when the backend restarts, after which their IDs return `404`; the client should then start a new conversation.

Response `200`:

```json
{
  "conversationId": "9b2f6c1e-3d4a-4f8b-a1c2-5e6d7f8a9b0c",
  "message": {
    "id": "4e30915d-918e-4922-a601-0c284d32da65",
    "role": "assistant",
    "content": "Try Divinity: Original Sin 2 for deep tactical combat, The Witcher 3 for story, or Baldur's Gate 3 for choice-driven adventure.",
    "createdAt": "2026-11-30T10:00:00.000Z"
  }
}
```

`conversationId` is returned on every successful response. `id` is a UUID and `createdAt` is an ISO 8601 timestamp. `content` is the LLM-generated text, trimmed. The example text is illustrative.

### Errors

Every error uses the same shape. `details` appears only for validation errors. Internal error messages, provider responses and stack traces are never sent to clients. The frontend shows `error.message` to users, so messages are written for end users.

```json
{
  "error": {
    "message": "Invalid request body",
    "details": [{ "path": "message", "message": "message must not be empty" }]
  }
}
```

| Status      | When                                                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`       | Malformed JSON, or the body fails validation: not a JSON object, `message` missing, not a string, empty or too long, or `conversationId` not a UUID                                      |
| `404`       | Unknown route or unsupported method; or an unknown `conversationId` (message `Conversation not found`)                                                                                   |
| `409`       | The conversation is still waiting for the reply to an earlier message. Message: `This conversation is still waiting for a reply. Please try again shortly.`                              |
| `413`       | Request body larger than 32kb                                                                                                                                                            |
| other `4xx` | Other request-parsing failures (e.g. unsupported encoding); message `Invalid request`                                                                                                    |
| `500`       | Unexpected server error (generic message only)                                                                                                                                           |
| `502`       | The LLM failed in a way retrying is unlikely to fix: upstream 4xx (e.g. invalid key), invalid or incomplete response, empty text. Message: `The assistant couldn't generate a response.` |
| `503`       | The LLM is temporarily unavailable: network failure or upstream 429/500/502/503/504. Message: `The assistant is temporarily unavailable. Please try again.`                              |
| `504`       | No complete LLM response within 45 seconds. Message: `The assistant took too long to respond. Please try again.`                                                                         |

`503` and `504` reflect a basic "retrying may help" classification, not a guarantee. The backend never retries automatically. Its 45-second LLM timeout is deliberately below the frontend's 60-second request timeout, so users receive the backend's message rather than a browser timeout.

CORS allows only the origin in `CORS_ORIGIN`, for `GET` and `POST`. Start with ordinary JSON; introduce SSE streaming only after the basic flow works.

The backend should eventually return validated, discriminated response blocks (for example, text and game lists) with stable identifiers and structured game metadata. The frontend renders these using known components, not arbitrary model-generated HTML or executable code.

Define request/response schemas jointly with the frontend before implementation. Authentication, pagination and streaming contracts should be introduced deliberately, not assumed to exist.

## 10. Local development

Requires Node.js 22 or later, which loads `.env` files natively (no `dotenv`).

```bash
cd agent
npm ci
cp .env.example .env
npm run dev
```

The API runs at <http://localhost:8000>. The server refuses to start, and lists the problems, if the environment is invalid.

| Variable         | Required | Description                                                                           |
| ---------------- | -------- | ------------------------------------------------------------------------------------- |
| `PORT`           | No       | Port to listen on, 1–65535. Defaults to `8000`                                        |
| `CORS_ORIGIN`    | Yes      | Allowed frontend origin, e.g. `http://localhost:5173`. No path or trailing slash      |
| `GEMINI_API_KEY` | Yes      | Google Gemini API key. Secret: keep it only in `.env`; it is never logged or returned |
| `GEMINI_MODEL`   | Yes      | Gemini model ID, e.g. `gemini-3.5-flash-lite`. Letters, digits, `.`, `_` and `-` only |

| Command                | Description                         |
| ---------------------- | ----------------------------------- |
| `npm run dev`          | Start with reload on file changes   |
| `npm run build`        | Compile to `dist/`, excluding tests |
| `npm start`            | Run the compiled server             |
| `npm test`             | Run the tests                       |
| `npm run typecheck`    | Type-check, including tests         |
| `npm run lint`         | Run ESLint                          |
| `npm run format`       | Format files with Prettier          |
| `npm run format:check` | Check formatting                    |

The pre-push hook in `.githooks/` runs lint and the format check. Enable it once per clone with `git config core.hooksPath .githooks`.

Automated tests never call the real Gemini API and need no credentials: the provider tests mock `fetch`, and all other tests use a fake `LlmProvider`.

`agent/experiments/` holds local learning scripts (such as the original Gemini experiment). It is ignored by Git, ESLint and Prettier and is not part of the application.

Never commit `.env` or local Claude settings containing private information. Document every new variable in `.env.example`.

## 11. Instructions for AI-assisted development

Claude Code and other coding assistants should:

- Read this README and inspect existing code and package configuration before proposing changes.
- Work on one learning milestone at a time. Explain the concept, proposed files, data flow and trade-offs before implementing a substantial new module.
- Prefer small, understandable implementations over premature abstractions or framework magic.
- Do not install new frameworks, choose external providers, restructure the repository or change public API contracts without discussing the decision.
- Preserve strict TypeScript, existing ESLint and Prettier conventions. Avoid `any` and unsafe assertions; do not suppress lint errors merely to make checks pass.
- Add focused tests for new business logic, validation and failure cases. Run relevant checks and report actual results and unresolved issues.
- Keep frontend and backend contracts synchronized; do not silently change the other repository.
- Update documentation and roadmap status when a milestone is completed. Distinguish implemented behavior from proposed behavior.

## 12. Initial scope and non-goals

Prioritize a useful, small gaming assistant with real data, a simple chat experience, watchlist, minimal persistent memory and one RAG example. Price-drop and release alerts are later features. Avoid general-purpose assistant functionality, autonomous purchases, complex multi-agent systems and unnecessary infrastructure during the initial learning phase.
