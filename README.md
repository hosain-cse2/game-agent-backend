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
    AGENT <-->|Messages and tool requests| LLM[Claude API]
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

| Area                 | Choice / direction                                             |
| -------------------- | -------------------------------------------------------------- |
| Runtime and language | Node.js, TypeScript                                            |
| HTTP API             | Express                                                        |
| LLM                  | Anthropic Claude API, direct SDK/API integration               |
| Runtime validation   | Zod (planned)                                                  |
| MCP                  | Official TypeScript MCP SDK (planned)                          |
| Persistence          | PostgreSQL proposed; finalize when needed                      |
| Vector storage       | pgvector proposed; finalize with RAG implementation            |
| Embeddings           | Provider/model to be selected separately                       |
| Game data            | Real external game API; provider not yet selected              |
| Quality              | ESLint, type-aware linting, Prettier, TypeScript               |
| Testing              | Unit and integration testing; runner to be selected            |
| Infrastructure       | Docker and GitHub Actions planned; deployment target undecided |

Do not assume the Claude Code subscription provides application API credits. Application credentials and billing are separate. Keep provider credentials exclusively on the backend.

## 6. Current repository structure

```text
game-agent-backend/
├── .claude/
│   └── settings.local.json
├── .github/
│   └── workflows/
├── agent/
│   ├── src/
│   │   ├── config/
│   │   ├── core/
│   │   ├── features/
│   │   ├── integrations/
│   │   ├── app.ts
│   │   └── index.ts
│   ├── .prettierignore
│   ├── .prettierrc
│   ├── eslint.config.mjs
│   ├── package.json
│   ├── package-lock.json
│   └── tsconfig.json
├── docs/
├── infrastructure/
├── mcp-server/
├── .gitignore
└── README.md
```

The Express application and `/health` route exist. `app.ts` configures the application; `index.ts` starts the server. Feature directories and the MCP server are currently placeholders. Do not treat planned modules as implemented.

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

## 8. Implementation roadmap

| Phase | Deliverable                                                              | Status                                             |
| ----- | ------------------------------------------------------------------------ | -------------------------------------------------- |
| 1     | Express, TypeScript, linting, formatting, health endpoint                | Foundation reported in place; verification pending |
| 2     | Environment validation, error handling, frontend/backend chat round trip | Next                                               |
| 3     | Direct Claude API integration and basic conversation                     | Planned                                            |
| 4     | Structured outputs, validation, error handling and bounded retries       | Planned                                            |
| 5     | Manual tool calling with a small tool registry                           | Planned                                            |
| 6     | Manual Agent Loop with termination and execution limits                  | Planned                                            |
| 7     | Separate MCP server, discovery and real game data                        | Planned                                            |
| 8     | Persistence, watchlist, conversation history and user memory             | Planned                                            |
| 9     | One minimal RAG ingestion and retrieval flow                             | Planned                                            |
| 10    | Personalized agent combining tools, memory and RAG                       | Planned                                            |
| 11    | Testing, Docker, CI/CD and deployment hardening                          | Planned; test incrementally throughout             |
| 12    | Compare/refactor using AI frameworks                                     | Later                                              |

The first milestone is `React → POST /api/chat → Express → JSON response → React`. A temporary response is acceptable for this integration test only. Replace it with real LLM and game data as the relevant modules are implemented.

## 9. API and frontend coordination

`GET /health` is the existing health endpoint. `POST /api/chat` is the proposed first chat endpoint. Start with ordinary JSON; introduce SSE streaming only after the basic flow works.

The backend should eventually return validated, discriminated response blocks (for example, text and game lists) with stable identifiers and structured game metadata. The frontend renders these using known components, not arbitrary model-generated HTML or executable code.

Define request/response schemas jointly with the frontend before implementation. Conversation IDs, authentication, pagination and streaming contracts should be introduced deliberately, not assumed to exist.

## 10. Local development

```bash
cd agent
npm ci
npm run
```

Use `npm run` to inspect available scripts. The intended quality commands are `npm run lint`, `npm run format:check` and `npm run typecheck`; confirm they exist in `package.json`. Use the existing development/start script and configured port. Add a documented `.env.example` when introducing environment variables, and never commit `.env` or local Claude settings containing private information.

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
