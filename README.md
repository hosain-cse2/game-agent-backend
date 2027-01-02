# GameAgent — Backend

> A learning-first agentic AI backend for intelligent game discovery and personalized gaming assistance.

**Status:** Stage 9 (LangChain) completed; Stage 10 (LangGraph) in progress: the agent loop runs as a LangGraph `StateGraph` (10.3.2) — see [Project status](#2-project-status) | **Architecture:** Modular monolith + separate MCP servers | **Language:** TypeScript

## 1. Project vision

GameAgent is a conversational gaming assistant that helps users discover games, explore game details, find upcoming releases, maintain a watchlist and receive personalized recommendations using real game data.

The primary objective is to understand agentic AI architecture by building its fundamental components manually before adopting higher-level AI frameworks. A working product is important, but understanding the architecture, trade-offs and reliability mechanisms is equally important.

The initial target is a small end-to-end prototype within one week of focused learning. Advanced features are incremental goals, not prerequisites for the first release.

## 2. Project status

| Stage | Name                          | Status                                                    |
| ----- | ----------------------------- | --------------------------------------------------------- |
| 1     | Project Foundation            | Completed                                                 |
| 2A    | Backend Chat API              | Completed                                                 |
| 2B    | Frontend Integration          | Completed                                                 |
| 3     | Direct LLM Integration        | Completed                                                 |
| 4A    | Multi-turn LLM Communication  | Completed                                                 |
| 4B    | Conversation State Management | Completed (in-memory)                                     |
| 4C    | Tokens and Token Accounting   | Completed                                                 |
| 4D    | Context Engineering           | Completed                                                 |
| 5     | Structured Outputs            | Completed (learning; production use deferred to Stage 13) |
| 6     | Native Tool Calling           | Completed                                                 |
| 7     | Agent Loop                    | Completed                                                 |
| 8     | Model Context Protocol (MCP)  | Completed                                                 |
| 9     | LangChain                     | Completed (9.7 deferred to Stage 10)                      |
| 10    | LangGraph                     | In progress (10.3.1 and 10.3.2 completed)                 |

**Implemented today:** a React chat UI (separate repository) talks to `POST /api/chat`, which answers multi-turn conversations with Gemini through a provider-independent `LlmProvider`. Conversation history and cumulative token usage are server-owned and kept **in memory**; each request sends only the newest complete turns that fit an estimated input token budget. The model can call a local tool (`calculate`) and the tools of the standalone MCP servers that are configured (`searchGames` with `GAME_MCP_SERVER_PATH`, `getGameReviews` with `GAME_REVIEWS_MCP_SERVER_PATH`) inside a bounded agent loop: up to 5 inferences, 10 executed tool calls and 50 seconds per message. Requests and LLM responses are validated at runtime, and failures map to safe, classified error responses.

**Not implemented yet:** summarization, retries, structured output (removed as unused in Stage 9.3; planned for Stage 13), real game data (the MCP server uses a static sample catalogue), LangGraph checkpointing and streaming, persistence, memory, RAG, authentication and deployment. The remaining stages are listed in the [roadmap](#10-learning-and-implementation-roadmap).

## 3. Learning objectives and philosophy

### Learning objectives

- Direct LLM integration: prompts, messages, tokens, context windows and inference.
- Structured outputs and runtime schema validation.
- Converting probabilistic model outputs into predictable, deterministic application behavior.
- Manual tool calling and Agent Loop orchestration.
- MCP clients, servers, tool discovery and execution.
- Persistent conversation history and personalized memory.
- Retrieval-augmented generation (RAG), embeddings and semantic search.
- Conversational UI integration and structured UI responses.
- Reliability, testing, security, observability, deployment and CI/CD.

### Learning philosophy

- **Theory before implementation.** Understand a concept before building it.
- **One learning milestone at a time.** Finish, verify and document a stage before starting the next.
- **Mechanisms before frameworks.** Implement a small manual version of each core agentic AI capability before introducing abstractions such as LangChain, LangGraph or Spring AI. The fundamentals were built manually in Stages 1–7; LangChain and LangGraph follow in Stages 9 and 10 to reduce custom implementation complexity.
- **Relate each milestone to framework abstractions,** so the manual version explains what the framework does.
- **Deterministic application behavior around probabilistic LLM outputs.** The backend decides; the model proposes.
- **KISS, YAGNI and SOLID.** Avoid premature abstractions and unnecessary infrastructure.
- **Learn broadly, implement minimally.** Each stage separates essential learning objectives, a minimum implementation and optional enhancements. Covering a technique in theory is not a commitment to implement it.

## 4. Repository boundaries

GameAgent consists of two Git repositories:

| Repository            | Responsibility                                                                         |
| --------------------- | -------------------------------------------------------------------------------------- |
| `game-agent-frontend` | React conversational UI, game cards, watchlist and client-side state                   |
| `game-agent-backend`  | HTTP API, AI orchestration, business logic, persistence, MCP server and infrastructure |

The frontend and backend must be independently releasable. The Agent application and MCP server live in the same backend repository but are intended to be independently runnable and deployable. Avoid additional microservices until there is a concrete need.

## 5. Architecture

### 5.1 Current architecture (implemented)

```mermaid
flowchart LR
    UI["React frontend<br/>game-agent-frontend"] -->|"POST /api/chat<br/>HTTP JSON"| API

    subgraph AGENT_APP["Agent application: agent/"]
        API["Express app<br/>CORS, 32kb JSON limit"] --> ROUTE["Chat router + controller<br/>Zod request validation"]
        ROUTE --> SVC["ChatService<br/>server-owned history<br/>per-conversation in-flight guard"]
        SVC -->|"stored history +<br/>user message"| AGT["AgentExecutor<br/>LangGraph StateGraph: callLlm and executeTools<br/>limits, deadline, metrics"]
        AGT <-->|"full history in,<br/>selected context out<br/>(before every inference)"| CTXSEL["selectContext()<br/>token budget, sliding window<br/>pure function"]
        AGT -->|"tool calls"| TOOLS["Tool registry + executor<br/>local: LangChain tool(), Zod-validated by invoke()<br/>external: context checked here"]
        TOOLS -->|"external tools"| MCPC["MCP client<br/>integrations/mcp<br/>one connection per server, discovered at startup"]
        CTXSEL --> EST["Token estimator<br/>local, approximate"]
        SVC -->|"addTurnUsage()"| USAGE["Cumulative ConversationUsage<br/>pure function, no service"]
        SVC -->|"messages + usage<br/>saved together"| STORE[("ConversationStore<br/>in-memory Map, frozen copies")]
        AGT <-->|"LlmRequest: selected context + deadline signal<br/>LlmResponse: text or tool calls + TokenUsage"| PORT["LlmProvider<br/>provider-independent interface"]
        GEM["GeminiProvider<br/>maps to/from LangChain messages<br/>validates, maps to LlmResponse + TokenUsage"] -.->|implements| PORT
        SVC --> LOG["Usage log<br/>console.info, 8-char ID"]
        ROUTE -.->|"ZodError, HttpError, LlmError"| ERR["Central error handler<br/>safe JSON errors"]
    end

    GEM -->|"LangChain ChatGoogle<br/>generateContent, 45s timeout, no retries"| GAPI["Google Gemini API"]
    MCPC -->|"stdio child process<br/>(optional)"| MCPS["game-mcp-server<br/>searchGames"]
    MCPC -->|"stdio child process<br/>(optional)"| MCPR["game-reviews-mcp-server<br/>getGameReviews"]
```

How to read it:

- **One request:** the controller validates the body, then `ChatService` loads the conversation and guards it against concurrent requests (`409`). The `AgentExecutor` selects the turns that fit the input budget, sends only those to the `LlmProvider`, runs any requested tools and repeats until the model answers or a limit forces a final answer. Only after a successful reply does `ChatService` add the new turn to the **complete** stored history and save it with the updated `ConversationUsage` in one `update()`.
- **Token usage** flows from Gemini's `usageMetadata` → LangChain's `usage_metadata` → `GeminiProvider` (validated, mapped to `TokenUsage`) → `AgentExecutor` (summed over the run's inferences) → `ChatService` → `addTurnUsage()` → `ConversationStore`. It is logged, never returned to the client.
- **Errors** from validation, the service or the provider are thrown and turned into safe JSON responses by the central error handler (the dotted arrow covers errors raised anywhere in the request).
- **Composition root:** `index.ts` validates the environment, creates the `GeminiProvider`, the `ConversationStore` and the tool registry (local tools, plus the tools of each configured MCP server) once and injects them into `createApp()`. It is the only file that knows Gemini and the MCP servers are in use.
- **MCP (optional):** external tools reach `game-mcp-server` and `game-reviews-mcp-server` through the MCP client over stdio, one connection per configured server; see [MCP integration](#mcp-integration).

### 5.2 Target architecture (not implemented)

```mermaid
flowchart TD
    UI["React conversational UI"] <-->|"HTTP JSON; SSE streaming later"| API["Express API"]
    API --> ORCH["Agent orchestration<br/>Agent Loop, execution state, limits"]

    subgraph CTX["Context engineering"]
        COMPOSE["Context composition<br/>instructions, history, memory,<br/>retrieved knowledge, tool results"] --> PRIO["Prioritization + token budget"]
        PRIO --> SELECT["Selection and trimming"]
    end

    ORCH -->|"every iteration"| COMPOSE
    HIST[("Persistent conversation history")] --> COMPOSE
    MEM["Personalized memory"] --> COMPOSE
    RAG["RAG retrieval"] --> COMPOSE

    SELECT -->|"inference request"| LLM["LlmProvider<br/>provider-independent"]
    LLM <--> PROV["LLM provider API"]
    LLM -->|"structured output"| POLICY["Structured output validation<br/>+ deterministic execution policy"]

    POLICY -->|"invalid: bounded re-prompt"| ORCH
    POLICY -->|"validated tool call"| TOOLS["Tool registry"]
    TOOLS --> BIZ["Deterministic business operations<br/>e.g. watchlist"]
    TOOLS --> MCPC["MCP client"]
    MCPC <-->|MCP| MCPS["Game MCP server<br/>separate application"]
    MCPS --> GAME["External game data API"]
    TOOLS -->|"tool result"| ORCH

    POLICY -->|"final answer"| RESP["Validated response builder<br/>UI blocks, game cards"]
    RESP --> API

    BIZ --> DB[("Persistent storage<br/>proposed: PostgreSQL")]
    HIST --> DB
    MEM --> DB
    RAG --> EMB["Embeddings"]
    RAG --> VEC[("Vector storage<br/>proposed: pgvector")]

    subgraph CROSS["Cross-cutting, applied to every component"]
        REL["Reliability"]
        SEC["Security"]
        OBS["Observability"]
        TEST["Testing"]
        CICD["Deployment + CI/CD"]
    end
```

This diagram shows **responsibilities**, not the current implementation and not a list of folders or services to create. The **Agent Loop** is the cycle `orchestration → context composition → LLM → validation → tool execution → tool result → orchestration`: every tool result goes back through context composition before the next inference request, and the loop ends with a validated final answer or when an execution limit is reached. The backend controls execution; the LLM only proposes responses and tool calls. MCP is a protocol for accessing capabilities, not the agent itself.

### 5.3 Architectural decisions

**Confirmed** (in force now):

- Two separate Git repositories: frontend and backend.
- The Agent application is a **modular monolith**; the MCP server is a separately runnable and deployable application inside the backend repository.
- **Provider-independent LLM integration:** features depend on `LlmProvider` and provider-independent types (`LlmMessage`, `LlmResponse`, `TokenUsage`), never on Gemini directly.
- **Manual implementation before AI framework adoption.** Done for the fundamentals (Stages 1–7); frameworks are introduced from Stage 9.
- **Framework boundaries after Stage 9 (LangChain).** Each component uses LangChain only where it reduced our own code without losing behaviour:
  - **LangChain:** chat models and messages (`ChatGoogle` behind `LlmProvider`), local tool definitions and execution (`tool()`, `tool.invoke()`) and tool binding (`bindTools()`).
  - **Official MCP SDK:** multi-server MCP integration (`connectMcpServers()`). LangChain's MCP adapter was not adopted: see [LangChain MCP adapter evaluation](#mcp-integration).
  - **Our own:** context selection, token estimation (improved in Stage 9.6) and cumulative token accounting. LangChain's token counting and `trimMessages()` were not adopted: see [Context engineering](#context-engineering).
  - **Deferred:** structured final output to Stage 13; agent orchestration moved from our manual loop to a LangGraph `StateGraph` in Stage 10.3.2 (see [LangGraph orchestration](#langgraph-orchestration-stage-10)).
- **Functional-first architecture with explicit dependency injection:** factory functions and closures, dependencies passed in manually (no DI framework), one composition root (`index.ts`). Classes only where they add something, such as `LlmError` and `HttpError` for `instanceof` checks.
- **KISS, YAGNI and SOLID.** New modules are created only when an implementation requires them.

**Proposed** (not decided; finalize when the stage needs them): PostgreSQL for persistence, pgvector for vector storage, the embedding provider, the external game data provider, the MCP transport (stdio vs. Streamable HTTP), SSE streaming, Docker and the deployment target. See [Technology stack](#6-technology-stack).

### 5.4 Target Agent responsibilities

These are architectural responsibilities, **not mandatory future folders**. A responsibility gets its own module only when an implementation justifies it; until then it stays in the module that already owns it (for example, conversation state currently lives in `features/chat`).

| Responsibility (possible module) | Responsibility                                                  |
| -------------------------------- | --------------------------------------------------------------- |
| `features/chat`                  | Chat routes, controller, service and request/response contracts |
| `features/agent`                 | Agent Loop, orchestration, prompts and execution state          |
| `features/conversations`         | Conversation persistence and history                            |
| `features/watchlist`             | Deterministic watchlist operations                              |
| `features/users`                 | Identity and user ownership when introduced                     |
| `features/memory`                | Persistent user preferences and relevant context                |
| `features/rag`                   | Document ingestion, retrieval and context augmentation          |
| `integrations/llm`               | Provider-specific LLM communication                             |
| `integrations/mcp`               | MCP client, discovery and tool invocation                       |
| `integrations/embeddings`        | Embedding provider integration                                  |
| `core/validation`                | Shared validation utilities and execution safeguards            |
| `core/errors`                    | Application errors and error handling                           |
| `core/reliability`               | Timeouts, bounded retries and fallbacks                         |
| `core/logging`                   | Structured logging and diagnostics                              |
| `config`                         | Validated environment configuration                             |
| `database`                       | Database connections and migrations when introduced             |

Keep feature-specific schemas and business logic within their owning feature.

### 5.5 Target MCP server

A separate Node.js application exposing game capabilities. Implemented: `searchGames` over a static sample catalogue in `mcp-server/game-mcp-server/` (see [MCP server](#mcp-server)). Further tools, such as game details and upcoming releases, are proposed, not implemented contracts. A second server, `mcp-server/game-reviews-mcp-server/` (`getGameReviews`, fictional sample reviews), was added in Stage 9.5.2 and is connected since Stage 9.5.3.

The MCP server owns game-provider integration and tool input/output validation. It does not own LLM orchestration, conversation history or personalized memory. The server uses stdio for local learning; Streamable HTTP remains a candidate for independent network deployment.

## 6. Technology stack

| Area                 | Choice / direction                                                                                                        | Status                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Runtime and language | Node.js (22.9+), TypeScript                                                                                               | In use                                                                  |
| HTTP API             | Express 5                                                                                                                 | In use                                                                  |
| LLM                  | Google Gemini API via LangChain `ChatGoogle` (`@langchain/google`), behind a provider-independent `LlmProvider` interface | In use (provider replaceable)                                           |
| Runtime validation   | Zod (environment configuration, request bodies and Gemini responses)                                                      | In use                                                                  |
| CORS                 | `cors` middleware, origin from `CORS_ORIGIN`                                                                              | In use                                                                  |
| Quality              | ESLint, type-aware linting, Prettier, TypeScript                                                                          | In use                                                                  |
| Testing              | Node's built-in `node:test`, run through `tsx`                                                                            | In use                                                                  |
| AI frameworks        | LangChain and LangGraph (TypeScript)                                                                                      | LangChain chat model, messages and tools in use (Stage 9); LangGraph `StateGraph` runs the agent loop (Stage 10.3.2) |
| MCP                  | Official TypeScript MCP SDK v2 (`@modelcontextprotocol/server` and `/client`), stdio transport                            | In use (server and client)                                              |
| Persistence          | PostgreSQL                                                                                                                | Proposed; finalize when needed                                          |
| Vector storage       | pgvector                                                                                                                  | Proposed; finalize with RAG                                             |
| Embeddings           | Provider/model to be selected separately                                                                                  | Undecided                                                               |
| Game data            | Real external game API                                                                                                    | Planned (Stage 13)                                                      |
| Infrastructure       | Docker and GitHub Actions; deployment target undecided                                                                    | Planned                                                                 |

Gemini is the current provider, not a permanent choice: features depend only on `LlmProvider`, so another provider can replace it by implementing that interface and changing one line in `index.ts`. Do not assume an AI coding-assistant subscription provides application API credits; application credentials and billing are separate. Keep provider credentials exclusively on the backend.

## 7. Current repository structure

```text
game-agent-backend/
├── .githooks/
│   └── pre-push                  # Runs lint and format checks for both projects before every push
├── .github/
│   └── workflows/                # Empty: no CI workflows yet
├── agent/
│   ├── src/
│   │   ├── config/
│   │   │   ├── env.ts            # Validates environment variables at startup
│   │   │   └── env.test.ts
│   │   ├── core/
│   │   │   ├── logging/
│   │   │   │   ├── logger.ts         # createLogger(): console with an optional debug level
│   │   │   │   └── logger.test.ts
│   │   │   ├── errors/
│   │   │   │   ├── error-handler.ts  # 404 handler and central error handler
│   │   │   │   └── http-error.ts     # HttpError: expected client errors (400, 404, 409)
│   │   │   └── lifecycle/
│   │   │       ├── graceful-shutdown.ts  # createShutdown(): stop HTTP, bounded wait, cleanup (once)
│   │   │       └── graceful-shutdown.test.ts
│   │   ├── features/
│   │   │   ├── chat/
│   │   │   │   ├── chat.routes.ts      # createChatRouter(chatService): POST /api/chat
│   │   │   │   ├── chat.controller.ts  # createPostChat(chatService): validates, replies
│   │   │   │   ├── chat.service.ts     # createChatService(): history, in-flight guard, persistence, usage
│   │   │   │   ├── chat.service.test.ts
│   │   │   │   ├── context.config.ts   # ContextConfig: defaults, validation, effective budget
│   │   │   │   ├── context.config.test.ts
│   │   │   │   ├── context.selector.ts # selectContext(): newest complete turns that fit (pure)
│   │   │   │   ├── context.selector.test.ts
│   │   │   │   ├── token.estimator.ts  # Local, approximate token estimation (pure)
│   │   │   │   ├── token.estimator.test.ts
│   │   │   │   ├── conversation.store.ts  # createConversationStore(): in-memory Map
│   │   │   │   ├── conversation.store.test.ts
│   │   │   │   ├── conversation.usage.ts  # addTurnUsage(): cumulative token usage (pure)
│   │   │   │   ├── conversation.usage.test.ts
│   │   │   │   ├── chat.schema.ts      # Zod request schema
│   │   │   │   ├── chat.types.ts       # Request and response types
│   │   │   │   └── chat.service.tools.test.ts  # Tool calling through the chat service
│   │   │   ├── agent/
│   │   │   │   ├── agent.executor.ts       # createAgentExecutor(): LangGraph graph, limits, deadline, metrics
│   │   │   │   ├── agent.executor.test.ts
│   │   │   │   └── agent.state.ts          # agentGraphState: LangGraph state of one run
│   │   │   └── tools/
│   │   │       ├── tool.registry.ts        # createToolRegistry(): local (LangChain tool()) and external (JSON Schema) tools
│   │   │       ├── tool.executor.ts        # executeToolCalls(): check context, run, controlled results
│   │   │       └── calculator.tool.ts      # The "calculate" LangChain tool (add, subtract, multiply, divide)
│   │   ├── integrations/
│   │   │   ├── mcp/
│   │   │   │   ├── mcp.connection.ts   # createStdioTransport(), connectMcpTools(): connect, discover, register
│   │   │   │   ├── mcp.tools.ts        # toExternalTool(): MCP tool → ExternalTool; result and error mapping
│   │   │   │   ├── mcp.connection.test.ts  # In-memory MCP server
│   │   │   │   └── mcp.agent.test.ts   # Agent loop with MCP tools; real stdio server
│   │   │   └── llm/
│   │   │       ├── llm.types.ts        # Provider-independent contracts (LlmProvider, TokenUsage, ...)
│   │   │       ├── llm.errors.ts       # LlmError: sanitized, classified LLM failures
│   │   │       └── gemini/
│   │   │           ├── gemini.provider.ts       # createGeminiProvider(): LlmProvider on LangChain's ChatGoogle
│   │   │           └── gemini.provider.test.ts
│   │   ├── app.ts                # createApp(config): middleware, routes, error handling
│   │   ├── app.test.ts           # HTTP tests for the API
│   │   └── index.ts              # Composition root: config, tools, MCP, server, shutdown
│   ├── experiments/              # Local learning scripts; ignored by Git, ESLint and Prettier
│   ├── .env.example
│   ├── .prettierignore
│   ├── .prettierrc
│   ├── eslint.config.mjs
│   ├── package.json
│   ├── package-lock.json
│   ├── tsconfig.json             # Used by type checking, linting and tests
│   └── tsconfig.build.json       # Production build; excludes test files
├── docs/                         # Placeholder
├── infrastructure/               # Placeholder
├── mcp-server/                   # One independent Node.js project per MCP server (not a package itself)
│   ├── game-mcp-server/          # Standalone MCP server: searchGames over sample data (own README)
│   │   ├── src/
│   │   │   ├── index.ts          # Entry point: serves the MCP server over stdio
│   │   │   ├── server.ts         # createServer(): McpServer with its tools registered
│   │   │   ├── server.test.ts    # Integration tests: SDK client and server, in memory
│   │   │   ├── data/games.ts     # Static sample catalogue
│   │   │   └── tools/
│   │   │       ├── search-games.ts       # Schemas and search logic (no MCP SDK)
│   │   │       └── search-games.test.ts
│   │   ├── eslint.config.mjs, .prettierrc, .prettierignore
│   │   ├── package.json, package-lock.json
│   │   ├── tsconfig.json, tsconfig.build.json
│   │   └── README.md
│   └── game-reviews-mcp-server/  # Standalone MCP server: getGameReviews over fictional sample reviews (own README)
│       ├── src/                  # Same layout: index.ts, server.ts, data/reviews.ts, tools/get-game-reviews.ts, tests
│       ├── package.json, package-lock.json, tsconfig*.json, eslint and Prettier config
│       └── README.md
├── .gitignore
└── README.md
```

Implemented: validated environment configuration, CORS, centralized error handling, `GET /health` and `POST /api/chat` answered by the Gemini API through the `LlmProvider` abstraction, with multi-turn conversations and cumulative token accounting kept in memory, and token-budgeted context selection. The agent uses the tools of each standalone MCP server whose path is set (`GAME_MCP_SERVER_PATH`, `GAME_REVIEWS_MCP_SERVER_PATH`). All other target responsibilities are still placeholders. Do not treat planned modules as implemented.

## 8. Implementation details

### LLM integration

- **Current behavior.** One LLM request per user message, containing a fixed GameAgent system prompt, the **newest complete turns that fit the input budget** (see [Context engineering](#context-engineering)) and the new message, with `temperature: 1`, `maxOutputTokens: 1024`, a 45-second timeout covering the whole exchange, no retries and no streaming.
- **Dependency inversion.** `features/chat` depends on the `LlmProvider` type only. Tests pass a fake provider.
- **The provider is stateless.** `LlmProvider.generate()` receives the ordered messages to send on every call and knows nothing about conversation IDs or storage.
- **LangChain underneath (Stage 9.2).** The provider uses LangChain's `ChatGoogle` (`@langchain/google`) for the HTTP call, the Gemini request format and response parsing. It maps our messages to `SystemMessage`, `HumanMessage`, `AIMessage` and `ToolMessage`, and the returned `AIMessage` back to `LlmResponse`. LangChain stays inside `gemini.provider.ts`: no LangChain type reaches the domain types, the agent, the conversation store or the HTTP layer. `@langchain/google` replaces `@langchain/google-genai`, which LangChain is deprecating.
- **No hidden retries, our timeout.** LangChain retries up to 6 times by default; the provider sets `maxRetries: 0`, so one inference is exactly one Gemini request. Streaming is off. The 45-second timeout and the caller's deadline are passed as one abort signal, and an already-expired signal stops the call before anything is sent.
- **Gemini responses are untrusted.** LangChain does not validate the values it passes through, so the provider validates what it reads from the `AIMessage` with Zod (`safeParse`), requires `finishReason: STOP` (LangChain returns `MAX_TOKENS` and `SAFETY` answers as successes), keeps only text blocks (thinking is a separate `reasoning` block and is dropped) and rejects empty text. Token usage is mapped to the provider-independent `TokenUsage` (see [Token accounting](#token-accounting)); the model version falls back to the configured model.
- **Failures** become an `LlmError` carrying only sanitized diagnostics (kind, upstream status, retryable flag, provider reason code). LangChain's Google error classes are not exported, so they are recognized by their public fields (`statusCode`, `blockReason`, the error name). Their messages can quote the response body, so they are never kept: raw provider messages and response bodies are never stored, logged or returned.

### Structured output

Not part of the application. Structured output means that the model's final answer must match a predefined schema. It is different from tool argument schemas, structured tool results (MCP `structuredContent`) and the HTTP request schema, which are all in use.

- **Stage 5 (learning).** A manual implementation was built, tested and validated against the live Gemini API: `LlmRequest.outputFormat` mapped to Gemini's `responseFormat`, `generateStructured()` with Zod validation, the `invalid_json` and `schema_mismatch` errors, and the schema reserved in context selection. No feature ever used it.
- **Stage 9.3 (cleanup).** An investigation found no production caller, so the unused implementation was removed instead of being migrated to LangChain. It remains available in Git history, including the tag `v0.1.0-manual`.
- **Stage 13 (planned).** Structured output returns with a real feature, using LangChain's `withStructuredOutput()` (see the [roadmap](#10-learning-and-implementation-roadmap)).

### Tool calling

Added in Stage 6. The model can ask the backend to run a tool through Gemini's native function calling; the provider never runs a tool itself. The local tool is `calculate`; external tools come from the MCP server (see [MCP integration](#mcp-integration)).

Tool calls are run by the agent loop (see [Agent loop](#agent-loop)). Tool calls and results are never stored in the conversation.

**Tool registry and validation** (`features/tools`). Tools are registered once in `index.ts`. Since Stage 9.4, a local tool is a LangChain tool made with `tool()` (`@langchain/core/tools`): a name, a description, a Zod object schema and a function. The registry generates the JSON Schema sent to the model from that schema (`z.toJSONSchema`, `io: 'input'`, without `$schema`), and runs the tool with `tool.invoke()`, which validates the model's arguments against the schema before the function runs. Duplicate names, schemas that can't be converted, and tools with their own `context` argument fail at startup; a schema that isn't a `z.object()` is a type error. Tools are provider-independent: they never see Gemini structures.

**Tool-call context.** The registry adds a required `context` string to **every** tool's parameters: a short statement of the call's purpose, the selected items, which value belongs to which item, and any assumptions or estimates. The registry validates it (non-empty after trimming) and removes it before the tool runs, so tools never handle it. It exists because each later inference sees only what earlier ones wrote: the tool call, with its context, followed by the result. The context is not repeated in the result. Example:

```json
{
  "context": "Total monthly household expenses estimated at 1200 for rent, 400 for groceries, and 150 for utilities.",
  "operation": "add",
  "numbers": [1200, 400, 150]
}
```

**Failures are data for the model.** An unknown tool, invalid arguments (including a missing context) or a failing tool becomes an error result (`unknown_tool`, `invalid_arguments`, `execution_failed`), and the model then answers the user. Only a `ToolError`'s message is passed on; any other error becomes "The tool failed unexpectedly." A local tool's invalid arguments arrive as LangChain's `ToolInputParsingException`; its message (`Received tool input did not match expected schema`, followed by Zod's errors, never the arguments) becomes the `invalid_arguments` message. A local tool's result must be JSON (plain objects, arrays, strings, finite numbers, booleans, `null`); anything else becomes "The tool returned an invalid result."

**`calculate`** adds, subtracts, multiplies or divides a list of 2–100 numbers, left to right, rejecting division by zero and non-finite values. Its description allows numbers given by the user, retrieved from external sources or determined by the model, and asks the model not to present estimates as verified facts.

**Gemini.** Since Stage 9.4, the provider binds the tools with LangChain's `bindTools()`, passing each provider-independent definition in LangChain's generic (OpenAI-style) tool format with the tool choice. LangChain turns them into Gemini `functionDeclarations` with `parameters` (Gemini's OpenAPI-based schema subset) and maps the choice to Gemini's mode (`auto → AUTO`, `required → ANY`, `none → NONE`). Requests without tools are not bound and stay exactly as before. The model's tool-call turn is sent back unchanged: the LangChain `AIMessage` is kept as opaque `providerState`, so thought signatures, call ids and part order are preserved. In `parts`, text comes before the tool calls. Each result becomes a `ToolMessage` linked to its call by id; Gemini receives it as `{ result: "<JSON string>" }`, all results of a turn in one content, in call order. When Gemini omits a call id, LangChain generates one (`lc-tool-call-…`) and never sends it back. Function-call turns without text are valid.

**LangChain tool calling (Stage 9.4).** Replaced by LangChain: the hand-written `Tool` type (now `tool()`), the registry's own argument validation (now `tool.invoke()`) and the hand-built Gemini declarations (now `bindTools()`). Kept on purpose:

- **The JSON Schema generation**: LangChain's `toJsonSchema()` would mark fields that have a default as required, so the model would have to send them.
- **The `context` argument**: the registry still adds it to every definition, checks it and removes it before the tool runs, for local and MCP tools alike (one shared check).
- **The agent loop, executor and error codes**: limits, deadline, batch rejection, token accounting and logging are unchanged. LangChain's tool runner and `createAgent()` are not used (LangGraph is Stage 10).
- **The MCP tools**: still `ExternalTool`s with their own validation on the server, on the official MCP SDK (LangChain's MCP adapter was evaluated in Stage 9.5 and not adopted; see [MCP integration](#mcp-integration)).

How a local tool is run: the registry calls `tool.invoke()` with a LangChain `ToolCall` that has **no id**, so LangChain returns the tool's own value instead of a `ToolMessage`, and checks at runtime that it is JSON (LangChain types tool output as `any`). The deadline signal is passed as the `signal` option: LangChain rejects a call whose signal has already fired without running the tool.

Behavioral differences and limitations:

- **Schemas reach Gemini reduced to its subset.** `bindTools()` keeps only the keywords Gemini's `parameters` support (`type`, `properties`, `required`, `enum`, `items`, `minimum`/`maximum`, `minLength`, `minItems`/`maxItems`, `description`, `anyOf`, …) and drops the rest (`additionalProperties`, `$schema`, `const`, `oneOf`, …). For `calculate` and `searchGames` nothing is lost: every constraint they use is supported, and property order (`context` first) is kept. A schema with `$ref` or a union type (`"type": ["string", "number"]`) makes every request with that tool fail before anything is sent; the current tools have neither. Previously the provider sent `parametersJsonSchema`, which passed any JSON Schema unchanged. Still open: MCP servers can publish arbitrary JSON Schema, so a future server with schemas outside this subset needs a decision (reject such a tool at registration, simplify the schema, or send it as `parametersJsonSchema`). The Stage 9.5 adapter evaluation showed that LangChain's MCP adapter passes schemas through unchanged, so it would not solve this: the limitation is in binding tools to the model, not in the MCP client. Both current MCP tools fit the subset.
- **A missing context is now reported on its own.** The tool's own arguments are validated by LangChain when it runs, so when the context is invalid they are not checked: the model gets the context error first and any argument errors on its next call. Previously both were reported together.
- **Argument error messages** start with LangChain's line "Received tool input did not match expected schema", followed by the same Zod errors as before.

**Live validation (2026-12-28, Stage 9.4, `gemini-3.5-flash-lite`).** Four chat requests (`POST /api/chat`), all HTTP 200, which made **8 Gemini inferences** in total (1 + 2 + 2 + 3: each tool round adds one), with tool execution confirmed by the debug logs (`LOG_LEVEL=debug`): a greeting answered without tool calls (1 inference); "1234.5 multiplied by 3" → `calculate multiply [1234.5, 3]` → `3703.5` (2 inferences, 1 tool round); Puzzle games → `searchGames {genre: "Puzzle", limit: 3}` (MCP) → three catalogue games, named with their catalogue prices (2 inferences, 1 tool round); two RPGs and their total → `searchGames {genre: "RPG", limit: 2}`, then, in a second tool round, `calculate add [59.99, 29.99]` → `89.98` (3 inferences, 2 tool rounds). Gemini sent its own call ids (`call_…`), each result was linked to its call, and the unchanged model turns (with thought signatures) were accepted in later rounds.

**Budget.** The tool definitions, tool calls and results count as mandatory context, estimated from their serialized JSON, without the opaque provider state (see [Context engineering](#context-engineering)). See [Agent loop](#agent-loop) for what happens when they no longer fit.

**Token accounting.** See [Agent loop](#agent-loop).

**Live validation (2026-12-20, Stage 6, single tool round).** Gemini accepted the declarations and `toolConfig`, returned function calls with its own `id`, and accepted the unchanged model turn followed by function responses in a `user` content. Before the `context` argument, the final answer repeatedly contradicted the tool when the model chose the values itself: the first inference returned only a call with guessed numbers and no text, and the second chose items and prices that didn't match. With the `context` argument and the current system prompt, three fresh conversations (6 calls: RPG games with estimated prices, user-provided prices, estimated household expenses) each produced a context linking items to values, and each final answer kept those items, values and the tool's total and labelled estimates as such.

**Counterexample (live, 2026-12-20, manual test after the three above).** "Give me any 4 games and their individual price and then total price", as the second message of a conversation. The first inference returned no text and `calculate` with `numbers: [19.99, 59.99, 29.99, 39.99]` and the context `"Total price of four games"`, which names no items. The tool correctly returned `149.96`. The final answer listed Hades ~$19.99, Baldur's Gate 3 ~$59.99, It Takes Two ~$39.99 and Stardew Valley ~$14.99 with a total of $134.96: one value differs from the tool call, and the total is the model's own, not the tool's. The context passed validation because it was non-empty. Three successes and one failure show that the `context` argument makes consistency more likely, not certain.

**What is guaranteed and what isn't:**

| Concern | Status | Notes |
| --- | --- | --- |
| Context validation and preservation | **Deterministic** | Every call has a non-empty `context` or is rejected; the call, with its context, and the result reach every later inference unchanged |
| Context completeness | Probabilistic | Nothing checks that the context names the items or links them to values (the counterexample's context didn't) |
| Adherence to tool results | Probabilistic | The model is told to treat results as authoritative but can ignore them |
| Factual grounding | Not provided | Values chosen by the model (for example prices) come from its own knowledge and are unverified |
| Final-answer consistency | Not guaranteed | The answer can contradict the tool call and result; no output validation exists yet |

Checking whether the context contains the call's numbers was considered and rejected: it wouldn't prove meaningful item-value links or a consistent final answer. Stronger output validation and deterministic control belong to Stage 14.

**Current limitations:**

- Values the model chooses itself (for example prices without a tool) come from its own knowledge and are unverified. `searchGames` (Stage 8) returns sample catalogue prices, not real ones.
- The context can be vague (see the counterexample) or list items and values only by order (Test 1), so links between items and values are not guaranteed.
- The final answer can contradict the tool result; this is not validated.
- Calls without a Gemini `id` (handled with locally generated ids that are never sent) were not observed live.

### Agent loop

Added in Stage 7. `AgentExecutor` (`features/agent/agent.executor.ts`) handles one user message: it calls the model, executes the requested tools, feeds the results back and repeats until the model answers or a limit forces an answer. It knows nothing about HTTP or conversation storage: `ChatService` passes it the stored history and the user message, and keeps the in-flight guard, persistence and cumulative usage. All execution state (tool calls, results, metrics) lives in the graph state of one `run()` and is discarded afterwards. Since Stage 10.3.2 the loop is a LangGraph graph with the same behaviour (see [LangGraph orchestration](#langgraph-orchestration-stage-10)).

**Limits** (`DEFAULT_AGENT_LIMITS`, validated when the app is built):

| Limit | Value | Meaning |
| --- | --- | --- |
| `maxInferences` | 5 | Inferences per message, including the final answer |
| `maxToolCalls` | 10 | Tool calls **executed** per message |
| `maxDurationMs` | 50 000 | Whole run; each Gemini request keeps its own 45 s timeout, and the frontend times out at 60 s |

**One iteration:**

1. Check the deadline and choose the tool choice: `none` for the last permitted inference, once 10 calls have been executed, or after a rejected batch; otherwise `auto`.
2. Select the context again. Older turns are dropped first; the user message and every tool call and result of this run are always kept, in order. Stored history is never changed.
3. Call the model with the run's deadline signal.
4. A text answer ends the run. Tool calls despite tool choice `none` fail the run (`502`, `UNEXPECTED_TOOL_CALL`).
5. Otherwise run the calls sequentially, in the model's order, and append the model's tool-call turn (unchanged, with its `providerState`) and the results. Tool failures become error results for the model, as in Stage 6.

**Oversized batch.** If one response asks for more calls than the remaining allowance, the whole batch is rejected: no call runs, every call gets a `tool_call_limit` error result with its own id, and the next inference uses `none`. These calls count as requested, not executed.

**Deadline.** One `AbortSignal.timeout(50 000)` per run is passed as `LlmRequest.signal`. The Gemini provider combines it with its own 45-second timeout through `AbortSignal.any()`, so an expiring deadline aborts the running request. The executor also checks the deadline before each inference and after each inference and tool batch. Tools can't be cancelled yet, so a slow tool is only detected after it finishes. A run past the deadline fails with the existing timeout error (`504`), even if the late inference produced an answer.

**Context overflow mid-loop.** A user message that is too long before any tool call still fails with `400`. If the run's own tool calls and results stop fitting, it fails with `LlmError` kind `context_limit` (`502`, "The assistant couldn't generate a response.") instead of blaming the user's message. Tool messages are never dropped or summarized. No final `none` inference is attempted in that case because it would be the same size: `none` requests still declare the tools, which Gemini needs in order to accept earlier tool-call turns.

**Token accounting.** The turn's usage is the sum of every inference in the run. If any of them didn't report usage, the whole turn is unreported, never a partial sum. Only saved turns are added to the conversation's totals, exactly once, by `ChatService`. When a run fails, the known usage of every inference, including a failed inference's usage carried on `LlmError.inference`, is logged as `LLM usage of an unsaved turn` with per-inference details.

**Metrics.** When the model called tools, the `LLM usage` log has an `agent` field (text-only turns log exactly as before):

| Field | Meaning |
| --- | --- |
| `inferences` | Inferences in the run |
| `toolRounds` | Inferences that asked for tools (executed or rejected) |
| `requestedToolCalls` | Calls the model asked for |
| `executedToolCalls` | Calls that ran (rejected batches excluded) |
| `failedToolCalls` | Executed calls that returned an error result |
| `stopReason` | `final_answer`: the model answered while it could still call tools. `inference_limit` or `tool_call_limit`: the answer was forced with tool choice `none` |
| `perInference` | Per inference: tool choice, estimated input tokens, usage (or `unreported`), outcome and the call counts above |

**Debugging tool calls.** With `LOG_LEVEL=debug`, every call logs `Tool call requested` (inference, tool round, call id, name, arguments with `context`) and `Tool call result` (the same ids, `status`, the result or error, and `durationMs` if it was executed). `status` is `success`, `failed` (executed, but returned an error) or `rejected` (never executed). If the deadline has passed before a batch starts, its requests have no result lines. Arguments and results can contain user data, so use this for local development only. Fields with sensitive names (such as `apiKey` or `password`) are redacted, but a secret inside ordinary text is not detected. Provider state and whole requests or responses are never logged.

**Known limitations:**

- The final answer can contradict the tool results; nothing checks it.
- Tools can't be cancelled, and a run that passes the deadline loses its answer.
- Token estimates for tool messages run about 1.4 times high (Stage 9.6), so `context_limit` can occur earlier than strictly necessary.
- Not included: retries or fallbacks, detection of repeated tool calls, context summarization and persistent agent state.

**Live validation (2026-12-21, `gemini-3.5-flash-lite`).** One user turn asked for the total price of 7 games at €39.99 and then a 15% discount on that total, in two dependent calculations. The run used 3 inferences and 2 tool rounds, and both tool calls succeeded:

| Inference | Tool call | Result | Input / output / total tokens |
| --- | --- | --- | --- |
| 1 | `multiply [7, 39.99]` | `279.93` | 442 / 44 / 486 |
| 2 | `multiply [279.93, 0.85]` | `237.9405` | 519 / 43 / 562 |
| 3 | none: final answer (`stopReason: final_answer`) | | 601 / 33 / 634 |

The second call used the first call's result. The final answer, checked manually in the chat, was correct. The turn and the new conversation's cumulative usage were both 1562 / 120 / 1682, the exact sum of the three inferences.

**Automated tests only (fake LLM, not validated live):** the inference and tool-call limits, oversized batch rejection, the 50-second deadline, `context_limit`, recoverable tool errors inside the loop and usage logging of failed runs. One successful live run shows that the loop works with Gemini, not that the model always chooses the right steps.

### LangGraph orchestration (Stage 10)

Since Stage 10.3.2, `AgentExecutor` runs the agent loop described in [Agent loop](#agent-loop) as a LangGraph `StateGraph` (`@langchain/langgraph` 1.8.2). The graph is built directly with the `StateSchema` API, not with LangChain's `createAgent()`. It is compiled once per `createAgentExecutor()`, and each `run()` invokes it with fresh state and its own deadline. The public interface `AgentExecutor.run(history, userMessage): Promise<AgentResult>` is unchanged. So are the behaviour, the errors and the logs: the existing executor tests passed unchanged and remain the regression suite.

**Architecture:**

```mermaid
flowchart LR
    SVC["ChatService<br/>stored history, in-flight guard,<br/>saving, cumulative usage"] -->|"run(history, userMessage)"| RUN

    subgraph EXECUTOR["AgentExecutor: features/agent"]
        RUN["run()<br/>fresh state and deadline<br/>builds AgentResult"] -->|"invoke()"| LLMN
        subgraph GRAPH["Compiled StateGraph, one per executor"]
            LLMN["callLlm node"] -->|"tool calls requested"| TOOLN["executeTools node"]
            TOOLN -->|"results appended"| LLMN
        end
    end

    LLMN -->|"before every inference"| CTX["selectContext()<br/>token estimator"]
    LLMN -->|"LlmRequest with the deadline"| PORT["LlmProvider<br/>GeminiProvider on LangChain ChatGoogle"]
    TOOLN -->|"calls with the deadline"| TEX["executeToolCalls()<br/>tool registry"]
    TEX --> LOCAL["calculate<br/>LangChain tool()"]
    TEX --> MCPC["MCP client<br/>official MCP SDK"]
    MCPC -->|"stdio"| MCPS["game-mcp-server"]
    MCPC -->|"stdio"| MCPR["game-reviews-mcp-server"]
```

**Graph** (`createAgentExecutor()` in `agent.executor.ts`):

```ts
const graph = new StateGraph(agentGraphState, agentRunContextSchema)
    .addNode('callLlm', callLlm)
    .addNode('executeTools', executeTools)
    .addEdge(START, 'callLlm')
    .addConditionalEdges(
        'callLlm',
        (state) => (state.answer === undefined ? 'executeTools' : END),
        ['executeTools', END],
    )
    .addEdge('executeTools', 'callLlm')
    .compile()
```

**Execution of one run:**

```mermaid
flowchart TB
    GSTART(["START<br/>history, userMessage,<br/>empty continuation and metrics"]) --> L1

    subgraph CALL_LLM["callLlm node"]
        direction TB
        L1["Check the deadline"] --> L2["Choose the tool choice<br/>none: last permitted inference,<br/>tool-call allowance used up or batch rejected<br/>otherwise auto"]
        L2 --> L3["selectContext()<br/>history, user message, continuation"]
        L3 --> L4{"Fits the budget?"}
        L4 -->|"yes"| L5["LlmProvider.generate()<br/>with the deadline signal"]
        L5 --> L6["Record the inference metrics<br/>estimated and reported tokens"]
        L6 --> L7["Check the deadline"]
        L7 --> L8{"Response"}
        L8 -->|"text"| L9["Set answer:<br/>final response and selected context"]
        L8 -->|"tool calls"| L10["Append the original<br/>tool-call message to the continuation"]
    end

    L4 -->|"no: 400 before any tool call,<br/>context_limit after"| FAIL
    L8 -->|"tool calls despite tool choice none"| FAIL
    L9 --> ROUTE{"answer set?"}
    L10 --> ROUTE
    ROUTE -->|"yes"| GEND(["END<br/>run() builds AgentResult"])
    ROUTE -->|"no"| T1

    subgraph EXECUTE_TOOLS["executeTools node"]
        direction TB
        T1["getToolCalls() of the last<br/>continuation message"] --> T2{"Within the remaining<br/>tool-call allowance?"}
        T2 -->|"no"| T3["Reject the whole batch<br/>tool_call_limit result per call<br/>forcedBy = tool_call_limit"]
        T2 -->|"yes"| T4["executeToolCalls()<br/>local or MCP, in order,<br/>with the deadline"]
        T4 --> T5["Record executed and failed calls"]
        T5 --> T6["Check the deadline"]
        T3 --> T7["Append the tool-result message"]
        T6 --> T7
    end

    T7 --> L1
    FAIL["Run fails with the original error<br/>the failing node logs the unsaved usage once"]
```

**Interactions for one chat request:**

```mermaid
sequenceDiagram
    participant CS as ChatService
    participant AE as AgentExecutor
    participant LG as LangGraph graph
    participant CX as selectContext()
    participant LP as LlmProvider
    participant TE as Tool executor
    participant MCP as MCP servers

    CS->>AE: run(history, userMessage)
    AE->>LG: invoke(fresh state, context with the deadline, recursionLimit)
    loop callLlm, then executeTools while the model requests tools
        Note over LG: callLlm node
        LG->>CX: select context (history, user message, continuation)
        CX-->>LG: selected messages, or does not fit
        LG->>LP: generate(selected messages, tools, tool choice, deadline)
        LP-->>LG: LlmResponse (text or tool-call message, usage)
        alt Tool calls requested
            Note over LG: executeTools node
            LG->>TE: executeToolCalls(calls, deadline), or reject the batch
            opt MCP tool
                TE->>MCP: callTool over stdio, with the deadline
                MCP-->>TE: tool result
            end
            TE-->>LG: results in call order
        else Final answer
            LG-->>AE: final state (answer, perInference, forcedBy)
        end
    end
    AE-->>CS: AgentResult (final, selected, usage, metrics)
    Note over CS,LG: On failure the node logs the unsaved usage once, and the original error reaches ChatService
```

**Nodes:**

| Node           | Responsibilities                                                                                                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `callLlm`      | Deadline checks before and after the inference. Remaining allowances and tool choice. `selectContext()` before every inference. The `400` or `context_limit` error. `LlmProvider.generate()`. Inference metrics. Rejection of tool calls made despite tool choice `none`. Appends the tool-call message, or sets the answer. |
| `executeTools` | Pending calls from `getToolCalls()` of the last continuation message. Allowance check: all or nothing. `executeToolCalls()` through the registry (local and MCP), in order, with the deadline. Executed and failed counts. `forcedBy` after a rejected batch. Appends the result message. |

**Graph state** (`agentGraphState` in `agent.state.ts`, request-scoped, plain replacement, no reducers):

| Field          | Type                                     | Purpose                                                                                                   |
| -------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `history`      | `readonly LlmMessage[]`                  | The stored conversation; never modified                                                                   |
| `userMessage`  | `LlmMessage`                             | The current user message                                                                                  |
| `continuation` | `readonly LlmInferenceMessage[]`         | This run's tool-call messages (exactly as the provider returned them) and result messages, in order       |
| `perInference` | `readonly InferenceMetrics[]`            | One entry per inference; the inference count, executed calls and usage are derived from it               |
| `forcedBy`     | stop reason, optional                    | Why the next or latest inference must answer; the final stop reason is `forcedBy ?? 'final_answer'`       |
| `answer`       | `{ final, selected }`, optional          | The final response and its selected context, set together; routing ends the graph once it is set          |

- **No redundant state.** The pending tool calls are `getToolCalls()` of the last continuation message. The inference and executed-call counts are derived from `perInference`. The remaining allowance counts only completed rounds, because the current inference has no executed calls when `executeTools` checks it.
- **`final` and `selected` became one field, `answer`.** They can't drift apart, and `AgentResult` is unchanged.
- **Message identity and `providerState`.** LangGraph replaces each input and node update with the parse result of its field schema. A `z.object()` schema would therefore copy every message and drop unknown keys, including `providerState` (Gemini's thought signatures). So every field uses `z.custom<T>()`, which only types the value and passes it through by reference. The existing executor test checks that later inferences receive the provider's tool-call objects themselves.

**Limits and guarantees:**

| Guarantee                                   | Where                                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 5 inferences, the last one with `none`      | `callLlm` (`perInference.length`)                                                                                         |
| 10 executed tool calls                      | `executeTools` rejects an oversized batch; `callLlm` switches to `none` once the allowance is used up                      |
| 50 s per run                                | One `AbortSignal.timeout()` per run in LangGraph's runtime `context`, checked by both nodes and passed to every inference and tool |
| Stop-reason precedence                      | `inference_limit`, then `tool_call_limit` from the executed calls, then a rejected batch, as before                       |
| `recursionLimit`                            | `2 × maxInferences` (10). This is a safety net only: the longest run has 2n − 1 node steps, and LangGraph also counts the input step, so it needs exactly 2n. Tested with `maxInferences` 1 and 5. |
| Per-conversation concurrency (`409`)        | `ChatService`, unchanged. Concurrent runs of one compiled graph are isolated (tested).                                   |

**Failure handling.** A node that throws makes `invoke()` reject with the same error object, so `HttpError` and `LlmError` reach the error handler unchanged. A failed node's update is lost, so each node logs the unsaved turn's usage itself, once, in its own `catch`: its input `perInference` plus its own inference's metrics. That includes the usage carried on `LlmError.inference`. `run()` doesn't log, so nothing is logged twice. The only error the graph runtime raises itself, `GraphRecursionError`, can't occur, because the business limits end every run first. The deadline is deliberately not passed as `invoke({ signal })`: LangGraph would wrap it in a new signal and reject with a generic `TimeoutError` instead of our `504` timeout.

**What LangGraph replaced, and what we kept:**

| Replaced by LangGraph                                          | Kept (our own code)                                                                                                       |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The manual `for (;;)` loop and its mutable run variables      | Limits, tool choice and stop reasons; context selection and token estimation; batch rejection                              |
| Control flow: two nodes, a conditional edge and the loop edge  | `LlmProvider` and the Gemini provider; the tool registry and `executeToolCalls()`; the MCP client                          |
| Per-run state handling: fresh, immutable state per `invoke()` | Metrics, `combineUsage()`, unsaved-usage logging, debug logs, error types and `AgentResult`                                |

Not used: checkpointing, persistence, streaming, the prebuilt `ToolNode`, `createAgent()`, `MessagesValue` and LangChain's MCP adapters. LangGraph is now a dependency, so the adapter's required LangGraph peer no longer counts against it. Its other limitations from Stage 9.5.5 still apply, so the client stays on the official MCP SDK.

### MCP server

Added in Stage 8. `mcp-server/game-mcp-server/` is an independent Node.js project with its own dependencies, configuration, tests and README. It uses the official TypeScript MCP SDK v2 (`@modelcontextprotocol/server`) over **stdio**, and exposes one tool, `searchGames`: it searches a static sample catalogue of 300 games in 20 genres by genre (case-insensitive, `limit` 1–10) and returns `structuredContent` plus the same result as text. The prices are sample values for learning, not real prices. Unit and integration tests run with Vitest; the integration tests use the SDK's own client.

GameAgent connects to it when `GAME_MCP_SERVER_PATH` is set (see [MCP integration](#mcp-integration)). See the [server's README](mcp-server/game-mcp-server/README.md) for schemas, commands and MCP Inspector instructions.

**Second server: `game-reviews-mcp-server` (Stage 9.5.2).** `mcp-server/game-reviews-mcp-server/` is a second independent project built the same way (same SDK, Zod, tooling and versions; no shared code). It was added to make GameAgent's MCP client deal with more than one server (integrated in Stage 9.5.3). Its one tool, `getGameReviews`, returns **fictional sample** ratings (0–10), pros, cons and a summary for 1–10 games, matched by exact name, case-insensitively; duplicates count once, and unknown games are listed in `notFound` instead of being invented. Its 24 games all exist in the `game-mcp-server` catalogue with the same names (RPG, Puzzle, Roguelike, Strategy and five more genres), so a later request can search games with one server and fetch their reviews with the other. The ratings and texts are written for this project, not taken from any review platform. The tool description tells the model that the reviews are fictional demo data, not real or verified reviews, and must not be attributed to critics, players or review sites. GameAgent connects to it when `GAME_REVIEWS_MCP_SERVER_PATH` is set.

```jsonc
// getGameReviews input
{ "gameNames": ["Baldur's Gate 3", "the witcher 3", "Unknown Game"] }

// structuredContent (also returned as JSON text)
{
    "reviews": [
        {
            "gameName": "Baldur's Gate 3",
            "rating": 9.5,
            "pros": ["Storytelling", "Character customization", "Meaningful choices"],
            "cons": ["Complex combat mechanics", "Long playtime"],
            "summary": "A story-driven RPG with extensive player choices."
        },
        { "gameName": "The Witcher 3", "rating": 9.3, "...": "..." }
    ],
    "notFound": ["Unknown Game"]
}
```

Build and run it on its own (it waits for an MCP client on stdin; see its [README](mcp-server/game-reviews-mcp-server/README.md) for MCP Inspector commands):

```bash
cd mcp-server/game-reviews-mcp-server && npm ci && npm run build && npm start
```

### MCP integration

Added in Stage 8 (8.6 integration, 8.7 review). GameAgent is an MCP **client**: it starts each configured standalone server as a child process, discovers its tools once and offers them to the model next to `calculate`. Since Stage 9.5.3 it connects to two servers, `game-mcp-server` (`searchGames`) and `game-reviews-mcp-server` (`getGameReviews`), each optional. The registry, the `AgentExecutor` and the LLM provider know nothing about MCP: only `integrations/mcp` imports the SDK (`@modelcontextprotocol/client` v2).

**Roles.**

| MCP role   | In GameAgent                                                       | Responsible for                                                                                           |
| ---------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| **Host**   | The agent application (`index.ts`, `AgentExecutor`)                | Owns the LLM, conversation, context and limits; decides which tool calls run; starts and stops the client |
| **Client** | `integrations/mcp` (one SDK `Client` per server)                   | One connection per server: handshake, discovery, `tools/call`, timeouts, result and error mapping         |
| **Server** | `mcp-server/game-mcp-server`, `mcp-server/game-reviews-mcp-server` | Tool definitions, tool-specific input validation, execution and data                                      |

**Transport: stdio.** The client starts the server as a child process and exchanges JSON-RPC messages over its stdin and stdout, one message per line. The server logs only to stderr, because anything on stdout would be read as a protocol message.

**Configuration.** One optional variable per server, each the server's built entry file, relative to `agent/`:

| Variable                       | Server                    | Tool             | Example                                               |
| ------------------------------ | ------------------------- | ---------------- | ----------------------------------------------------- |
| `GAME_MCP_SERVER_PATH`         | `game-mcp-server`         | `searchGames`    | `../mcp-server/game-mcp-server/dist/index.js`         |
| `GAME_REVIEWS_MCP_SERVER_PATH` | `game-reviews-mcp-server` | `getGameReviews` | `../mcp-server/game-reviews-mcp-server/dist/index.js` |

An unset variable disables that server (logged as `MCP server <name> disabled: <variable> is not set`); with neither, GameAgent runs with `calculate` only. Build each server first (`npm ci && npm run build` in its folder). `index.ts` holds the list of known servers (name, variable, path); a new server is one more entry there plus its variable in `config/env.ts`.

**Startup** (`index.ts`, `connectMcpServers()`), in this order: validate the environment → register local tools → check that each configured server's file exists (before any process starts) → for each server **in turn**: spawn it with the current Node binary (`process.execPath`, no shell) over stdio → connect (handshake) → list tools (following `nextCursor`) → register each one → then create the Express app → listen. Servers are connected one after the other, in the order of the list, so tools are registered in a fixed order (local, `game-mcp-server`, `game-reviews-mcp-server`). Connecting and each discovery page have a 10 s timeout. Any failure (missing file, process exits, handshake or discovery timeout, duplicate name, unsupported schema) of **any** configured server closes that server's client and every connection opened before it, which also ends their child processes; servers after it are never started. **Startup fails** with one message naming the server (`MCP startup failed for game-reviews-mcp-server: …`) and exit code 1. This keeps the Stage 8 policy: a configured server that can't start stops the app instead of running without its tools. The child gets the SDK's default minimal environment (`HOME`, `PATH`, `USER`, …), so `GEMINI_API_KEY` never reaches it; its stderr goes to GameAgent's stderr.

**Registration.** `registerExternal()` takes a protocol-independent `ExternalTool`: name, description, JSON Schema parameters and `execute(input, signal)`. The JSON Schema is **not** converted to Zod: the registry copies it (never mutating the server's schema), requires `type: "object"` with valid `properties`/`required`, rejects a schema that defines its own `context`, drops `$schema` and adds the same required `context` parameter local tools get:

```jsonc
// From the MCP server (tools/list)
{ "$schema": "http://json-schema.org/draft-07/schema#", "type": "object",
  "properties": { "genre": { "type": "string", "minLength": 1 }, "limit": { "type": "integer", "minimum": 1, "maximum": 10 } },
  "required": ["genre", "limit"] }

// Sent to the model
{ "type": "object",
  "properties": { "context": { "type": "string", "description": "…" }, "genre": { … }, "limit": { … } },
  "required": ["context", "genre", "limit"] }
```

**Validation: local vs external.** Local tools are validated by their Zod schema when LangChain's `tool.invoke()` runs them. For external tools the registry validates only `context` (then removes it); the server validates everything else and reports invalid arguments as a tool error, which the model sees as a recoverable `execution_failed` result. Unknown tool names are rejected by the executor before anything is sent.

**Results.** `isError` is checked first; its text becomes the error message (cut to 500 characters). Otherwise `structuredContent` is preferred (checked to be JSON); without it, the text content is used. The model receives one or the other, never both. Other content types (images, audio, resources) are rejected as "a result GameAgent cannot use". The SDK also validates `structuredContent` against the tool's output schema: the server checks its own output and sends `isError` ("Output validation error: …"), and the client throws `InvalidResult` if a server sends invalid output anyway.

**Tool names and routing.** Each discovered tool is registered with an `execute` bound to its own server's client, so a call always goes to the server that listed it; the executor and registry don't need to know which server that is. Tool names must be unique across local tools and all servers: a duplicate fails the startup on the later server (`MCP startup failed for <later server>: A tool named "<name>" is already registered`). Names are not prefixed with the server name, so the model sees the servers' own tool names. Logs from the MCP layer (`MCP server connected`, `MCP tool call failed`, `MCP server disconnected`) include the configured server name; per-call debug logs (`Tool call requested`/`result`) show the tool name, which maps to one server through the startup log.

**Timeouts and cancellation.** Each call gets `timeout: 10 s` and the run's deadline signal, so its effective limit is min(10 s, time left in the run). No call starts after the deadline. A tool timeout ("did not respond within 10 seconds") is a recoverable tool error; reaching the run deadline ends the run with the usual `timeout` error. On timeout or abort the SDK sends `notifications/cancelled`; the server may ignore it (`searchGames` does), so a cancelled call isn't guaranteed to stop. MCP calls count against the same limits as local tools (5 inferences, 10 tool calls, 50 s).

**Errors.** The model and frontend never see stack traces, paths or SDK messages: protocol errors become "The tool server rejected the call.", a closed connection "The tool is unavailable.", invalid results "The tool returned an invalid result.". Logs record the server, the tool name and a reason code (e.g. `REQUEST_TIMEOUT`, `-32602`). There is **no reconnect and no retry**: if a server process dies, a disconnect is logged for that server and its tools fail until GameAgent restarts; the other server's tools keep working.

**Shutdown.** On `SIGINT`/`SIGTERM`: stop accepting connections, wait up to 10 s for running requests (then close the remaining connections), close every MCP client (which ends their child processes; all are closed even if one fails), exit. It runs once even if signalled again.

**Example flow** (live run, Stage 8.6): "Find three RPG games and calculate their total price…" → inference 1 calls `searchGames {genre: "RPG", limit: 3}` (MCP) → inference 2 calls `calculate add [59.99, 29.99, 39.99]` (local) → inference 3 answers €129.97, noting these are sample catalogue prices. 3 inferences, 2 tool rounds, 2 executed tool calls.

**Example flow with both servers** (live run, Stage 9.5.3, `gemini-3.5-flash-lite`): "Search for RPG games, retrieve available sample reviews for those games, recommend two highly rated options, and calculate their total price using your available tools." → inference 1 calls `searchGames {genre: "RPG", limit: 5}` (`game-mcp-server`) → inference 2 calls `getGameReviews` for the five games (`game-reviews-mcp-server`; four reviews, `Persona 5 Royal` in `notFound`) → inference 3 calls `calculate add [59.99, 59.99]` (local) → inference 4 answers with Baldur's Gate 3 (9.5) and Elden Ring (9.4), "€119.98", describing the ratings as sample ratings from demo data. One chat request, 4 inferences, 3 tool rounds, 3 executed tool calls, no errors.

**LangChain MCP adapter evaluation (Stage 9.5.5).** `@langchain/mcp-adapters` 2.0.3 was evaluated as a replacement for `connectMcpServers()` and the result and error mapping, with a prototype on a separate branch (later deleted) and probes against real stdio servers. It is compatible on paper (CommonJS, MCP SDK v2, Zod 4, stdio, several servers), but it was **not adopted**:

- **Startup timeout and cleanup.** The adapter has no startup timeout and exposes no transport, process or abort signal for discovery. With a server that never answered the MCP handshake, discovery was still pending after 88 s and `close()` after 15 s, so a hanging server would hang GameAgent's startup. The current client fails after 10 s and ends the child process.
- **Argument validation.** LangChain checks the arguments against the JSON Schema before the server sees them, and its error has no detail ("Received tool input did not match expected schema"); today the model gets the server's message, e.g. `limit: Too big: expected number to be <=10`, and can correct its call.
- **Structured results.** `structuredContent` arrives as an artifact of a `ToolMessage` (only when the call has an id), so it still has to be unpacked, and SDK errors arrive wrapped in `ToolException` and still have to be mapped. Local and MCP tools could not share one registration path without that extra handling.
- **Complexity.** The prototype was 168 code lines against 205 for `mcp.connection.ts` and `mcp.tools.ts`, before restoring the missing behavior (detailed argument errors, disconnect and version logs, the startup timeout). Tests would need real child processes, because the adapter accepts no in-memory transport.
- **Dependencies.** It requires `@langchain/langgraph` (a required peer, imported at runtime) and adds `@modelcontextprotocol/core`: about 16 MB and 150 lockfile lines, for no use of LangGraph.

**Decision:** GameAgent keeps its client on the official MCP SDK. The adapter may be reconsidered later, for example in Stage 10 when LangGraph is a dependency anyway, if a future version adds a startup timeout or custom transports and brings a clear architectural benefit.

**Limitations.** One connection per server for the process lifetime; servers are started one after the other (startup time adds up); one failing server stops the startup, there is no option to start without it; duplicate tool names are rejected, not prefixed; tools are discovered once (no `tools/list_changed` handling); text and structured results only; schema keywords Gemini may not support are not filtered (the server enforces them anyway); the data is a static sample catalogue.

### Conversation state

The backend owns conversation history. The client sends only its latest message and, after the first reply, the `conversationId` the server returned.

- **Store.** `createConversationStore()` keeps conversations (`{ id, messages, usage }`, oldest message first) in a `Map` inside a closure. One store is created in `index.ts` and lives as long as the process; tests create their own. Stored conversations are frozen copies, so callers can't change history by accident.
- **Turns are saved only after success.** The service sends the selected context, which ends with the new user message, to the LLM, and saves the user message and the reply together only when the LLM call succeeds. A failed call changes nothing, and a failed first message creates no conversation.
- **Concurrent requests.** While a conversation waits for a reply, another message to it gets `409`. Different conversations run concurrently. The guard is a `Set` in the service and is always released (`try`/`finally`).
- **Temporary limitations (learning stage).** Conversations live in memory only: they are lost when the backend restarts, are not shared between processes, and the concurrency guard covers a single process. Stored history grows without limit; only what is sent to the LLM is bounded. There is no authentication, so anyone who knows a conversation ID can continue that conversation.

### Context engineering

Added in Stage 4D. The LLM is stateless, so history must be resent with every request. Instead of sending all of it, the backend sends what fits an application-level input budget.

**Conversation state and inference context are separate:**

| Concept            | What it is                                                                                                               | Bounded?                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| Conversation state | The complete history in `ConversationStore`                                                                              | No: never trimmed            |
| Inference context  | System prompt + tool definitions + selected turns + current message + the run's tool calls and results, for one LLM call | Yes: by the effective budget |

New history is always built from the complete stored history, never from the selected context, so trimming what is sent never deletes anything.

**Selection** (`selectContext()`, a pure function):

1. Estimate the mandatory context: the system prompt (counted once), the current user message, the tool definitions offered and the current run's tool calls and results (the continuation). If it exceeds the effective budget, nothing is sent: before any tool call the request fails with `400`; once the run has tool calls and results, it fails with `context_limit` (see [Context overflow mid-loop](#agent-loop)). Exactly equal is valid.
2. Walk back through the stored turns, newest first, adding each complete user + assistant turn whose whole estimate fits.
3. Stop at the first turn that does not fit. It is never skipped to include older turns, so the model never sees a gap.
4. Return the selected messages in chronological order with the estimated tokens and the included and excluded turn counts.

Messages are never truncated and turns are never split. If even the newest turn is too large, only the mandatory context is sent. Stored history that does not consist of complete turns is a bug and fails with `500`.

**Estimation** (`token.estimator.ts`) is local and approximate: `Math.ceil(content.length / charactersPerToken) + messageOverheadTokens` per message, where `length` counts UTF-16 code units. Tool definitions (together, as one piece of text) and tool-call and tool-result messages are estimated the same way from their serialized JSON. A tool call's opaque `providerState` (Gemini's thought signatures) is left out of the estimate but still sent unchanged (Stage 9.6, see below). There is no tokenizer dependency and no `countTokens` request.

**Configuration** (`DEFAULT_CONTEXT_CONFIG` in `context.config.ts`):

| Setting                 | Default | Meaning                                               |
| ----------------------- | ------- | ----------------------------------------------------- |
| `inputTokenBudget`      | 8192    | Application limit on input tokens per request         |
| `charactersPerToken`    | 3       | Characters per estimated token                        |
| `messageOverheadTokens` | 4       | Added per message, and once for the system prompt     |
| `safetyMargin`          | 0.1     | Fraction of the budget held back for estimation error |

The effective budget is `Math.floor(inputTokenBudget * (1 - safetyMargin))`: 7372 estimated tokens by default. It is separate from `maxOutputTokens` and far below the model's own limit. These are code constants, like `TEMPERATURE`, not environment variables; `createApp({ contextConfig })` can override them. They are validated when the app is built, so invalid settings, or a system prompt that alone exceeds the budget, stop the server from starting.

**Estimated vs. actual.** The budget is a hard limit on _estimated_ tokens and only a soft limit on _actual_ tokens. After each saved turn, the usage log records the estimate next to the provider's count. If the actual count exceeds `inputTokenBudget`, the reply is kept, the difference is logged and nothing is retried. Estimates never replace reported usage.

**Stage 9.6 evaluation and decision (2026-12-29).** Investigation only, offline and without new API calls: the per-inference estimates and Gemini's reported input tokens from the Stage 9.4 and 9.5.3 live runs were reused, and the 9.5.3 run (three tools, three tool rounds, four inferences) was replayed locally with each approach.

| Approach                                       | Estimate ÷ actual (inferences 1–4) | Notes                                                                                     |
| ---------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------- |
| Own estimate, with `providerState` (before)    | 1.46, 1.97, 2.32, 2.68             | Each tool round added ~550 estimated tokens of thought signatures; actual grew by 89–280 |
| Own estimate, without `providerState` (B1)     | 1.46, 1.43, 1.46, 1.47             | Stable, still a safe overestimate                                                         |
| 4 characters per token, without it (B2)        | 1.10, 1.08, 1.10, 1.11             | Matches Google's "about 4 characters per token"; one English scenario only                |
| LangChain `getNumTokens()`                     | 0.93, 0.98, 1.02, 1.05             | `ChatGoogle` has no model name, so a GPT-2 tokenizer is downloaded at runtime; can undercount |
| Gemini `countTokens`                           | not measured                       | Exact, but a network call before every inference, outside LangChain                       |

- **Implemented: B1.** Tool-call messages are estimated without their opaque `providerState`; it is still sent to Gemini unchanged. `charactersPerToken: 3`, the 10% safety margin, the selection algorithm and the token accounting are unchanged.
- **Deferred: B2** (3 → 4 characters per token). It is supported by a single English scenario; other languages, code and longer conversations are untested. It stays a separate, reversible configuration decision.
- **Retained: our own context engineering.** LangChain's `trimMessages()` could replace only the walk back over turns. The mandatory context, tool definitions in the budget, the `context_limit` error and the included/excluded turn counts would stay ours, it would need conversions to LangChain messages in provider-independent code, and with a budget too small for the mandatory context it returned `[undefined]` instead of failing. LangChain's token counting is not Gemini's tokenizer, and `ChatGoogle` 0.2.23 offers no model-specific counting.

**Current limitations:**

- The defaults are experimental and only **partly validated** (Stage 4D.6). One live request on 2026-12-16 with an English conversation near the budget was estimated at 6,861 input tokens; Gemini reported 4,076. So the estimate was about 1.7 times too high: safe, but history is dropped earlier than necessary. One sample does not justify changing the defaults. Other languages and code are untested; Japanese or Chinese can use more tokens per character than estimated.
- Excluded turns are invisible to the model: there is no summary of them, and the API does not tell the client (rolling summaries, structured memory and relevance-based retrieval are [future considerations](#future-considerations-documented-not-implemented)).
- Stored history is unbounded and in memory.

### Token accounting

Observational token accounting, added in Stage 4C. It records the usage the provider reports. It is not billing data and does not affect behavior: context selection uses local estimates, not these counts.

- **Per inference.** `LlmResponse.usage` is an optional `TokenUsage` (`inputTokens`, `outputTokens`, `totalTokens`). The Gemini provider reads LangChain's `usage_metadata` and keeps Gemini's meanings: `input_tokens` (= `promptTokenCount`) → `inputTokens`, `output_tokens − output_token_details.reasoning` (= `candidatesTokenCount`; LangChain's `output_tokens` also includes thinking tokens) → `outputTokens`, and `total_tokens` (= `totalTokenCount`) → `totalTokens`. No Gemini or LangChain field names leave `integrations/llm/gemini`.
- **The provider's total is kept as reported.** It is never computed as `inputTokens + outputTokens`: Gemini's total also includes other categories, such as thinking tokens (`thoughtsTokenCount`), so it can be larger.
- **Unknown is not zero.** Each count must be a non-negative integer, otherwise usage is `undefined` (unknown). LangChain reports a missing `usageMetadata` as zeros; a real inference always uses tokens, so a total of `0` also means unknown. Invalid usage never rejects an otherwise valid answer; the answer content itself is still validated strictly.
- **LangChain limitations (accepted in Stage 9.2).** LangChain fills each missing count with `0` and does not expose Gemini's raw counts, so a single missing count (for example only `candidatesTokenCount`) can no longer be detected and is counted as `0`. A blocked prompt (`blockReason`) or a response without candidates is thrown by LangChain before usage is read, so its usage is unknown.
- **Per conversation.** Each conversation stores a frozen `ConversationUsage`: the summed `inputTokens`, `outputTokens` and `totalTokens` of turns that reported usage, plus `reportedTurns` and `unreportedTurns`. When `unreportedTurns > 0`, the totals are known to be incomplete. `addTurnUsage()` is a pure function; there is no token service.
- **Counted exactly once, only for saved turns.** A turn's usage is added in the same `update()` that saves the turn, after a successful reply and under the per-conversation in-flight guard. Failed calls, `409` rejections and failed first messages add nothing. The totals therefore describe **reported usage of successfully saved turns**, not actual billable consumption: a request that fails after Gemini processed it (for example `MAX_TOKENS` or a timeout) may still be billed but is not counted. When Gemini answered but the answer was rejected (`incomplete`, `empty`), the reported usage is kept on `LlmError.inference` and written to the error log, but not added to the totals. After a timeout or network failure, the usage is unknown.
- **Not in the API.** Usage is not part of the `/api/chat` response.
- **Logging.** After each saved turn the service logs one `console.info('LLM usage', { conversationId, model, turn, conversation, context })` line, where `turn` is the turn's `TokenUsage` or `'unreported'`, `conversation` is the cumulative usage and `context` compares estimated with actual input tokens and gives the budgets and the included and excluded turn counts. It contains no message content and no keys, and only the first 8 characters of the conversation ID: enough to match log lines, while the full ID (which lets anyone continue the conversation) never reaches the logs. A logging failure is ignored, so it can never turn a saved turn into an error response.

#### Model limits

Verified for the configured model `gemini-3.5-flash-lite` (version `3.5-flash-lite-07-2026`) with the Gemini model metadata API (`GET https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite`) on 2026-12-07:

| Limit                                             | Value     | Set by                                                 |
| ------------------------------------------------- | --------- | ------------------------------------------------------ |
| Input token limit (context window for the prompt) | 1,048,576 | Model capacity (`inputTokenLimit`)                     |
| Output token limit                                | 65,536    | Model capacity (`outputTokenLimit`)                    |
| `maxOutputTokens`                                 | 1,024     | Application (`MAX_OUTPUT_TOKENS` in `chat.service.ts`) |
| `inputTokenBudget` (estimated tokens)             | 8,192     | Application (`context.config.ts`)                      |

Model capacity is the most the model can accept or produce. `maxOutputTokens` is our own, much lower cap per reply, chosen to keep answers short and costs bounded; a reply that reaches it ends with `finishReason: MAX_TOKENS` and is rejected as incomplete (`502`). The model also supports thinking, and thinking tokens count towards the reported total. Limits differ between models and versions: re-check them when `GEMINI_MODEL` changes.

## 9. Reliability and deterministic behavior

The LLM is a probabilistic component. Never assume that valid-looking model output is factually correct, authorized or safe to execute.

- Prefer provider-supported structured output or constrained generation where available; validate again at runtime.
- Treat external data as `unknown` until validated. TypeScript types do not validate runtime data.
- Validate tool names and arguments against an allowlisted registry and enforce business rules and authorization outside the model.
- Bound Agent Loop iterations, execution time and tool calls. Handle malformed responses, refusals and provider failures explicitly.
- Retry only suitable transient failures with bounded backoff; avoid repeating non-idempotent side effects blindly.
- Treat retrieved documents and tool results as untrusted data, not privileged instructions.
- Keep secrets out of logs, prompts, source control and frontend responses.
- Use deterministic application logic for watchlist changes and ownership checks; never rely solely on model decisions.

### Inference reliability: implemented vs. planned

| Mechanism                                                                                        | Status                                              |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| 45-second timeout covering connect, wait and body read                                           | Implemented (Stage 3)                               |
| Failure classification (`timeout`, `network`, `http`, `invalid_response`, `incomplete`, `empty`) | Implemented (Stage 3)                               |
| Transient vs. permanent flag (`retryable`) and mapping to `503`/`504` vs. `502`                  | Implemented (Stage 3)                               |
| Strict response validation; incomplete or empty answers rejected, never shown truncated          | Implemented (Stage 3)                               |
| Structured output validation (`invalid_json`, `schema_mismatch`), keeping the reported usage     | Removed in Stage 9.3 (unused); planned for Stage 13 |
| Bounded retries with backoff for transient failures                                              | Planned (Stage 4E)                                  |
| Fallback strategies (for example another model or a graceful degraded answer)                    | Planned (Stage 4E)                                  |

### Future considerations (documented, not implemented)

**Advanced context management.** The context window is a sliding window of complete turns; excluded turns are simply not sent. Rolling summaries of excluded turns, structured memory (facts and preferences extracted from conversations) and relevance-based retrieval of earlier turns or documents are future architectural options, to be evaluated with Stage 11 (Memory) and Stage 12 (RAG). None is decided or implemented.

**Validation failures are not all client errors.** The error handler maps every `ZodError` to `400`, which is correct only for request validation. A failure validating LLM output, tool arguments or external API responses is not the client's fault and must not become `400`: handle it inside the agent (re-prompt, bounded retry, fallback) or report it as a server-side or upstream error. The Gemini provider already follows this rule: it validates with `safeParse` and throws `LlmError`, which maps to `502`/`503`/`504`. Apply the same rule to tool arguments and game APIs when they are introduced.

**Production logging needs redaction.** `LlmError` failures are logged as sanitized diagnostics only, and the usage log contains only a shortened conversation ID. Other unexpected errors are still logged with `console.error(err)`, which prints the whole error object; errors from HTTP clients and provider SDKs can include request headers, API keys, prompts and user messages. Before production, introduce structured logging with redaction of sensitive fields (for example `authorization`, `x-api-key`, cookies and provider credentials), and decide deliberately whether user message content may be logged at all.

## 10. Learning and implementation roadmap

Stages 8–15 were reordered and renumbered after Stage 7 and again in Stage 8. Each planned stage lists **learning objectives** (theory to understand), a **minimum deliverable** (what we commit to build) and **optional** enhancements (only if justified). The exact scope of a stage is confirmed when it begins.

### Phase I — Application and LLM Fundamentals

| Stage | Name                   | Status    |
| ----- | ---------------------- | --------- |
| 1     | Project Foundation     | Completed |
| 2A    | Backend Chat API       | Completed |
| 2B    | Frontend Integration   | Completed |
| 3     | Direct LLM Integration | Completed |

- **1 — Project Foundation.** Delivered: Express + TypeScript project, type-aware ESLint, Prettier, pre-push hook, `GET /health`. Learned: project setup, quality tooling, strict TypeScript.
- **2A — Backend Chat API.** Delivered: validated environment configuration, CORS, centralized error handling, `POST /api/chat` with Zod request validation and a stable error shape. Learned: API contracts, runtime validation at system boundaries.
- **2B — Frontend Integration.** Delivered (frontend repository): the React chat UI calls `POST /api/chat` and shows replies and errors. Learned: frontend/backend contract coordination.
- **3 — Direct LLM Integration.** Delivered: Gemini `generateContent` via native `fetch` behind `LlmProvider`, Zod response validation, classified `LlmError`, 45-second timeout. Learned: prompts, system instructions, inference parameters, treating LLM responses as untrusted data.

### Phase II — Conversation and Context Management

| Stage | Name                                  | Status    |
| ----- | ------------------------------------- | --------- |
| 4A    | Multi-turn LLM Communication          | Completed |
| 4B    | Conversation State Management         | Completed |
| 4C    | Tokens and Token Accounting           | Completed |
| 4D    | Context Engineering                   | Completed |
| 4E    | Inference Reliability                 | Planned   |
| 4F    | Verification and Framework Comparison | Planned   |

- **4A — Multi-turn LLM Communication.** Delivered: the full ordered history is sent to the stateless `LlmProvider` on every call (bounded since 4D); the frontend continues conversations. Learned: LLM statelessness, message roles, history replay.
- **4B — Conversation State Management (in-memory).** Delivered: server-owned history keyed by `conversationId`, in-memory `ConversationStore` with frozen copies, `404` for unknown IDs, per-conversation in-flight guard (`409`); the frontend sends `conversationId` back. Durable persistence is Stage 11.
- **4C — Tokens and Token Accounting.** Delivered: provider-independent `TokenUsage`, cumulative per-conversation `ConversationUsage`, usage logging with a shortened ID, verified model limits. Learned: tokenization, context windows, cumulative token growth, model capacity vs. application limits.
- **4D — Context Engineering.**
  - Learning objectives: context engineering fundamentals; context composition and prioritization; context windows vs. application token budgets; sliding windows; message trimming; summarization strategies; context selection.
  - Minimum deliverable: one context management strategy in the backend, with tests and verification.
  - Delivered: local token estimation, a validated input budget, a sliding window of complete turns, and estimated vs. actual diagnostics, with tests (see [Context engineering](#context-engineering)). Verified (4D.6) with one live English sample: history trimming worked and the estimate was safe (about 1.7 times the actual count).
  - Not validated: estimation for other languages and for code. This is beyond the minimum deliverable and remains a documented limitation of [Context engineering](#context-engineering).
  - Optional: additional strategies (for example summarization) only if the first one proves insufficient.
- **4E — Inference Reliability.**
  - Learning objectives: timeouts, failure classification, transient vs. permanent failures, bounded retries, backoff, fallback strategies.
  - Already implemented: timeouts, classification and the `retryable` flag (see [Inference reliability](#inference-reliability-implemented-vs-planned)).
  - Minimum deliverable: bounded retries with backoff for transient LLM failures.
  - Optional: a fallback strategy.
- **4F — Verification and Framework Comparison.**
  - Learning objectives: map the manual implementation (messages, provider, state, token usage, context management, retries) to LangChain and LangGraph concepts.
  - Minimum deliverable: a written comparison and an end-to-end verification of Phase II. No framework is added to the application.

### Phase III — From Chatbot to AI Agent

| Stage | Name                                            | Status               |
| ----- | ----------------------------------------------- | -------------------- |
| 5     | Structured Outputs and Deterministic Validation | Completed (learning) |
| 6     | Manual Tool Calling                             | Completed            |
| 7     | Agent Loop and Orchestration                    | Completed            |

- **5 — Structured Outputs and Deterministic Validation.**
  - Learning objectives: probabilistic vs. deterministic behavior; structured outputs; JSON schemas; constrained generation; runtime schema validation; deterministic business rules; invalid-output recovery; error handling and bounded re-prompting.
  - Minimum deliverable: one structured response validated at runtime, with a bounded recovery path for invalid output.
  - Delivered (learning): a manual structured output implementation: `outputFormat` mapped to Gemini's `responseFormat`, `generateStructured()` with Zod validation, `invalid_json` and `schema_mismatch` errors, and schema tokens reserved in context selection. Tested with a fake provider and validated against the live Gemini API.
  - Not delivered: it was never used by a production feature, and there is no bounded recovery path for invalid output. The unused implementation was removed in Stage 9.3; it remains in Git history, including `v0.1.0-manual`. Production integration is deferred to Stage 13 (see [Structured output](#structured-output)).
- **6 — Manual Tool Calling.**
  - Learning objectives: tool definitions, tool registry, tool selection, tool argument validation, deterministic tool execution, returning tool results to the LLM.
  - Minimum deliverable: a small allowlisted registry with one or two validated tools and one tool round trip.
  - Delivered: native Gemini function calling behind `LlmProvider`, a Zod-based tool registry with a shared required `context` argument, a safe executor, a generic `calculate` tool and one tool round per message with combined token usage.
- **7 — Agent Loop and Orchestration.**
  - Learning objectives: manual Agent Loop (`LLM → tool request → validation → execution → tool result → LLM`), execution state, termination conditions, maximum iterations, execution time and tool-call limits, failure handling.
  - Minimum deliverable: a bounded manual loop that feeds tool results back through context composition.
  - Delivered: a provider-independent `AgentExecutor` with inference, tool-call and duration limits, a forced final answer, all-or-nothing rejection of oversized batches, a deadline propagated to Gemini, context selection before every inference, summed token usage, per-inference metrics and tool-call debug logging. Validated live with two dependent tool rounds (see [Agent loop](#agent-loop)).

### Phase IV — External Tools and Frameworks

| Stage | Name                         | Status      |
| ----- | ---------------------------- | ----------- |
| 8     | Model Context Protocol (MCP) | Completed   |
| 9     | LangChain                    | Completed   |
| 10    | LangGraph                    | In progress |

LangChain and LangGraph come after the fundamentals were implemented manually, to reduce custom implementation complexity.

- **8 — Model Context Protocol (MCP).**
  - Learning objectives: MCP architecture and protocol, MCP client and server, tool discovery, tool invocation, transport selection.
  - Minimum deliverable: the separate MCP server application with real external game data, used by the agent through an MCP client.
  - Delivered: the standalone `game-mcp-server` (official SDK v2, stdio) with `searchGames`, tested with the SDK client and MCP Inspector (8.5); GameAgent as MCP client over stdio, with startup discovery, JSON Schema pass-through, server-side validation, timeouts, cancellation and graceful shutdown (8.6); final review and documentation (8.7).
  - Deviation: the server uses a static sample catalogue instead of real external game data; real data integration moves to Stage 13.
- **9 — LangChain.**
  - Learning objectives: model, message, tool and structured output abstractions, and how they map to the manual implementation.
  - Minimum deliverable: selected custom components replaced by LangChain where that reduces complexity, with the public API unchanged.
  - Progress: 9.1 (fundamentals) completed; 9.2 (Chat Models and Messages: the Gemini provider on LangChain's `ChatGoogle` instead of manual REST, behind the unchanged `LlmProvider`; limitations under [Token accounting](#token-accounting)) completed; 9.3 (Structured Output cleanup: concepts and LangChain's `withStructuredOutput()` studied; the investigation found no production caller, so the unused manual implementation was removed; no experiment or migration is needed now) completed; 9.4 (LangChain Tool Calling: the calculator as a LangChain `tool()`, local tools validated and run by `tool.invoke()`, the Gemini provider binding tools with `bindTools()`; the manual agent loop and MCP tools kept; see [Tool calling](#tool-calling)) completed; 9.5, 9.6 and 9.8 completed (see below); 9.7 deferred to Stage 10. The manual implementation is preserved under the Git tag `v0.1.0-manual`.
  - Stage 9.5 (revised): Multiple MCP servers and LangChain's MCP adapter. The original plan was to replace GameAgent's MCP client with LangChain's MCP adapter (`@langchain/mcp-adapters`). With one server, the existing client on the official MCP SDK is small and simple, so the migration alone would add a dependency (the adapter requires `@langchain/langgraph`) without a clear benefit. The revised plan first adds a second server and connects both manually, then decides with evidence whether the adapter is worth it:
    - 9.5.1: MCP adapter fundamentals. Completed.
    - 9.5.2: a second standalone MCP server, `game-reviews-mcp-server` (see [MCP server](#mcp-server)). Completed.
    - 9.5.3: integrate both servers with the existing MCP SDK client (see [MCP integration](#mcp-integration)). Completed.
    - 9.5.4: evaluate the complexity of manual multi-server integration (+64 production code lines; a new server is about 7 lines in two files). Completed.
    - 9.5.5: evaluate LangChain's MCP adapter 2.0.3. Not adopted: see [LangChain MCP adapter evaluation](#mcp-integration). Completed.
    - 9.5.6: comparison, validation and merge. Completed.
  - Stage 9.5 status: **completed** (Multi-Server MCP Integration and Adapter Evaluation).
  - Stage 9.6: Context Engineering and Token Accounting, **completed**. Evaluated LangChain's token counting, `trimMessages()` and Gemini's `countTokens`; retained our own estimator and context selection, implemented B1 (the opaque `providerState` is left out of tool-call estimates) and deferred B2 (4 characters per token). Details under [Context engineering](#context-engineering).
  - Deferred: 9.7 (agent orchestration and middleware concepts) moves to Stage 10, so the agent loop is migrated once, to LangGraph, instead of twice in a row.
  - Stage 9.8: final review and architectural decisions, **completed**. The resulting framework boundaries are listed under [Architectural decisions](#53-architectural-decisions).
  - Stage 9 status: **completed**. Next: **Stage 10 — LangGraph**.
- **10 — LangGraph.**
  - Learning objectives: graphs, nodes, edges, state, checkpoints and execution control.
  - Minimum deliverable: the agent loop on LangGraph, compared with the manual `AgentExecutor` (limits, deadline, token accounting).
  - Also covers the agent orchestration and middleware concepts deferred from Stage 9.7. LangChain's MCP adapter can be reconsidered here (it requires LangGraph), if a newer version addresses the limitations found in Stage 9.5.5.
  - Optional: compare with Spring AI and enterprise agent platforms.
  - Progress: 10.3.1 (LangGraph foundation: `@langchain/langgraph` 1.8.2, the graph state, offline compatibility checks) completed; 10.3.2 (the agent loop as a two-node `StateGraph` behind the unchanged `AgentExecutor`; the manual loop removed) completed; next 10.4 (live validation). See [LangGraph orchestration](#langgraph-orchestration-stage-10).

### Phase V — Memory, Knowledge and Agent Architecture

| Stage | Name                                 | Status  |
| ----- | ------------------------------------ | ------- |
| 11    | Memory                               | Planned |
| 12    | Retrieval-Augmented Generation (RAG) | Planned |
| 13    | Advanced Agent Architecture          | Planned |

- **11 — Memory.**
  - Learning objectives: persistent storage, durable conversation history, watchlist operations, user preferences, persistent memory, memory retrieval and context injection, user identity and ownership where needed.
  - Minimum deliverable: durable conversations and watchlist, and minimal persistent preferences injected into context.
- **12 — Retrieval-Augmented Generation (RAG).**
  - Learning objectives: document ingestion, chunking, embeddings, vector storage, semantic search, retrieval, context augmentation.
  - Minimum deliverable: one minimal end-to-end RAG flow.
- **13 — Advanced Agent Architecture.**
  - Learning objectives: combining tools, conversation history, memory and RAG; more advanced orchestration patterns only where justified.
  - Minimum deliverable: personalized game recommendations as structured responses, validated response blocks and game cards in the conversational UI, based on real external game data integrated through the MCP server (replacing the static sample catalogue; the provider is not selected yet).
  - Planned: structured output with LangChain's `withStructuredOutput()`, introduced for this feature: answers that combine free-text explanations with structured game recommendations, game cards and validated response blocks, rendered by the frontend. The architecture and schemas are not decided yet.

### Phase VI — Reliability and Production

| Stage | Name                             | Status  |
| ----- | -------------------------------- | ------- |
| 14    | Agent Reliability and Evaluation | Planned |
| 15    | Production Readiness             | Planned |

- **14 — Agent Reliability and Evaluation.**
  - Learning objectives: agent evaluation, output validation, factual grounding, final-answer consistency, failure recovery.
  - Minimum deliverable: a repeatable evaluation set for agent behavior and a check of final answers against tool results.
- **15 — Production Readiness.** Authentication and authorization, security and governance, prompt injection safeguards, structured logging and redaction, observability and tracing, token and cost monitoring, production reliability, testing, Docker, CI/CD and deployment. Testing, security and reliability are addressed **incrementally in every stage**; Stage 15 completes and hardens them system-wide.

### Who handles what

| Concern                                                   | Stage | Not covered there                    |
| --------------------------------------------------------- | ----- | ------------------------------------ |
| Inference request failures: timeouts, retries, fallbacks  | 4E    | Bad content in a successful response |
| Invalid or unexpected LLM-generated output                | 5     | Transport and provider failures      |
| Agent execution failures, orchestration and termination   | 7     | Single-request reliability           |
| Agent evaluation and final-answer consistency             | 14    | Single-request reliability           |
| System-wide production readiness                          | 15    | Building features for the first time |
| Conceptual framework comparison (no framework in the app) | 4F    | Adding framework dependencies        |
| Practical framework integration and evaluation            | 9, 10 | —                                    |

## 11. API and frontend coordination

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

| Status      | When                                                                                                                                                                                                                                                                                                      |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`       | Malformed JSON, or the body fails validation: not a JSON object, `message` missing, not a string, empty or too long, or `conversationId` not a UUID. Also a message that does not fit the input budget; message `Your message is too long for the assistant to process. Please shorten it and try again.` |
| `404`       | Unknown route or unsupported method; or an unknown `conversationId` (message `Conversation not found`)                                                                                                                                                                                                    |
| `409`       | The conversation is still waiting for the reply to an earlier message. Message: `This conversation is still waiting for a reply. Please try again shortly.`                                                                                                                                               |
| `413`       | Request body larger than 32kb                                                                                                                                                                                                                                                                             |
| other `4xx` | Other request-parsing failures (e.g. unsupported encoding); message `Invalid request`                                                                                                                                                                                                                     |
| `500`       | Unexpected server error (generic message only)                                                                                                                                                                                                                                                            |
| `502`       | The LLM failed in a way retrying is unlikely to fix: upstream 4xx (e.g. invalid key), invalid or incomplete response, empty text, or tool results that no longer fit the input budget. Message: `The assistant couldn't generate a response.` |
| `503`       | The LLM is temporarily unavailable: network failure or upstream 429/500/502/503/504. Message: `The assistant is temporarily unavailable. Please try again.`                                                                                                                                               |
| `504`       | No complete LLM response within 45 seconds, or the whole agent run took longer than 50 seconds. Message: `The assistant took too long to respond. Please try again.` |

`503` and `504` reflect a basic "retrying may help" classification, not a guarantee. The backend never retries automatically. Its 45-second LLM timeout and 50-second agent-run deadline are deliberately below the frontend's 60-second request timeout, so users receive the backend's message rather than a browser timeout.

CORS allows only the origin in `CORS_ORIGIN`, for `GET` and `POST`. Start with ordinary JSON; introduce SSE streaming only after the basic flow works.

The frontend currently renders `content` as Markdown with `react-markdown`, without raw HTML, so model output never becomes live HTML. The target is for the backend to return validated, discriminated response blocks (for example, text and game lists) with stable identifiers and structured game metadata, which the frontend renders with known components, never arbitrary model-generated HTML or executable code.

Define request/response schemas jointly with the frontend before implementation. Authentication, pagination and streaming contracts should be introduced deliberately, not assumed to exist.

## 12. Local development

Requires Node.js 22.9 or later: the npm scripts load `.env` natively with `--env-file-if-exists` (no `dotenv`).

```bash
cd agent
npm ci
cp .env.example .env
npm run dev
```

The API runs at <http://localhost:8000>. The server refuses to start, and lists the problems, if the environment is invalid.

| Variable                       | Required | Description                                                                                                              |
| ------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------ |
| `PORT`                         | No       | Port to listen on, 1–65535. Defaults to `8000`                                                                           |
| `CORS_ORIGIN`                  | Yes      | Allowed frontend origin, e.g. `http://localhost:5173`. No path or trailing slash                                         |
| `LOG_LEVEL`                    | No       | `info` (default) or `debug`. `debug` also prints tool arguments and results                                              |
| `GEMINI_API_KEY`               | Yes      | Google Gemini API key. Secret: keep it only in `.env`; it is never logged or returned                                    |
| `GEMINI_MODEL`                 | Yes      | Gemini model ID, e.g. `gemini-3.5-flash-lite`. Letters, digits, `.`, `_` and `-` only                                    |
| `GAME_MCP_SERVER_PATH`         | No       | Built `game-mcp-server` entry, relative to `agent/`. Unset disables that server. See [MCP integration](#mcp-integration) |
| `GAME_REVIEWS_MCP_SERVER_PATH` | No       | Built `game-reviews-mcp-server` entry, relative to `agent/`. Unset disables that server                                  |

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

The pre-push hook in `.githooks/` runs lint and the format check for `agent/`, `mcp-server/game-mcp-server/` and `mcp-server/game-reviews-mcp-server/` (run `npm ci` in each first). Enable it once per clone with `git config core.hooksPath .githooks`. There are no CI workflows yet.

Automated tests never call the real Gemini API and need no credentials: the Gemini provider tests mock `fetch`; the chat service and HTTP tests use a fake `LlmProvider` (and a silent fake logger); the store, usage, context and environment tests need no LLM at all. MCP tests use in-memory MCP servers; one test starts both real built servers over stdio and is skipped (shown as skipped) if either isn't built.

To run with MCP tools, build the servers once and set their paths in `agent/.env`, then start the backend as usual (a server whose variable is unset is disabled):

```bash
cd mcp-server/game-mcp-server && npm ci && npm run build
cd ../game-reviews-mcp-server && npm ci && npm run build
# agent/.env:
# GAME_MCP_SERVER_PATH=../mcp-server/game-mcp-server/dist/index.js
# GAME_REVIEWS_MCP_SERVER_PATH=../mcp-server/game-reviews-mcp-server/dist/index.js
```

Each MCP server has its own commands; see the READMEs of [game-mcp-server](mcp-server/game-mcp-server/README.md) and [game-reviews-mcp-server](mcp-server/game-reviews-mcp-server/README.md).

`agent/experiments/` holds local learning scripts (such as the original Gemini experiment). It is ignored by Git, ESLint and Prettier and is not part of the application.

Never commit `.env` or local Claude settings containing private information. Document every new variable in `.env.example`.

## 13. Instructions for AI-assisted development

Claude Code and other coding assistants should:

- Read this README and inspect existing code and package configuration before proposing changes.
- Work on one learning milestone at a time. Explain the concept, proposed files, data flow and trade-offs before implementing a substantial new module.
- Prefer small, understandable implementations over premature abstractions or framework magic.
- Do not install new frameworks, choose external providers, restructure the repository or change public API contracts without discussing the decision.
- Preserve strict TypeScript, existing ESLint and Prettier conventions. Avoid `any` and unsafe assertions; do not suppress lint errors merely to make checks pass.
- Add focused tests for new business logic, validation and failure cases. Run relevant checks and report actual results and unresolved issues.
- Keep frontend and backend contracts synchronized; do not silently change the other repository.
- Update documentation and roadmap status when a milestone is completed. Distinguish implemented behavior from proposed behavior.

## 14. Initial scope and non-goals

Prioritize a useful, small gaming assistant with real data, a simple chat experience, watchlist, minimal persistent memory and one RAG example. Price-drop and release alerts are later features. Avoid general-purpose assistant functionality, autonomous purchases, complex multi-agent systems and unnecessary infrastructure during the initial learning phase.
