# Harness Playground

English | [日本語](README.ja.md)

A docker compose environment for learning how coding-agent harnesses — Claude Code, Codex CLI and pi — are built, by running the real harnesses against an LLM gateway that records every request they make and lets you answer as the model.

- **Harnesses** (one container, no internet): Claude Code 2.1.341, Codex CLI 0.177.0, pi 1.9.1, working on a tiny demo repository with one failing test. Use them from the UI (headless runs) or interactively in your own terminal (`docker compose exec harness claude`)
- **Playground UI** (http://localhost:3200) — runs each experiment one step at a time: the exact command line (editable), the sequence diagram of the agent loop, every LLM request decoded (system prompt, tools, conversation) with the model’s answer, the harness’s JSON output, and the change in the repository. The LLM is played by a script, by **you** (“You are the model”), or by the real API if you add a key. English and Japanese (switch with “日本語 / English” in the top-right corner)

![The agent loop: one request per turn, the whole conversation sent every time](docs/screenshots/loop.en.webp)

> [!WARNING]
> For local learning only. The harness container runs with `seccomp=unconfined` and `apparmor=unconfined` (Codex’s bubblewrap sandbox needs user namespaces) and the harnesses can run any command inside it. The keys in this repository are dummies; real API keys (optional, `.env`) stay in the playground container and every relayed request is billed. compose listens on `127.0.0.1` only. Do not expose this setup.

## Why

“A coding agent” is a loop: send the system prompt, the tool definitions and the whole conversation to an LLM; run the tool calls that come back; append the results; repeat until the answer has no tool call. Everything else — permission prompts, sandboxes, hooks, compaction, sessions, sub-agents, MCP, skills — is something the harness adds around that loop. This playground makes all of it visible on the real thing:

- one turn is one HTTP request, and the request grows every turn because the model keeps no state
- the same “read a file” and “edit a file” look completely different in each harness (Read / exec_command + apply_patch / read), and so do the results they send back
- a refusal (permission, sandbox, hook) is just a tool result the model reads
- harnesses defer tool definitions (MCP, tool search), truncate long outputs, and summarize the conversation when the context window fills up — you can trigger each of these and read the exact prompts
- you can play the model yourself and watch the harness act on your answer
- a ~100-line harness (`playground/server/mini.ts`) shows the core loop on its own

## Start

```sh
docker compose up -d --build
```

The first build downloads the three harnesses from npm (Claude Code’s native binary is ~320 MB); on Docker Desktop for Mac (Apple silicon) it took a few minutes. Later starts take seconds.

| URL / command | What |
| --- | --- |
| http://localhost:3200 | Playground UI |
| `docker compose exec harness claude` | Claude Code, interactive, in the demo repository |
| `docker compose exec harness codex` | Codex CLI, interactive |
| `docker compose exec harness pi` | pi, interactive |

The same information is on the playground’s home page (“Connection info”). Requests you make from your terminal show up in the HTTP trace too; switch “LLM answers” in the header to “Manual” to answer them from the browser.

Optional, to relay to the real APIs (“Relay to the real API” mode):

```sh
cp .env.example .env    # fill in ANTHROPIC_API_KEY and/or OPENAI_API_KEY
docker compose up -d playground
```

Stop and reset:

```sh
docker compose down      # everything back to the initial state on the next up (no volumes)
docker compose stop      # stop, keep the harness container's state
docker compose logs -f playground
```

Inside the UI, “Workspace and files” restores the demo repository, the harness config files and the session files without restarting.

## Screens

| The agent loop (sequence diagram, request sizes) | You are the model |
| --- | --- |
| ![Loop](docs/screenshots/loop.en.webp) | ![You are the model](docs/screenshots/you-are-the-model.en.webp) |
| **System prompt: where it lives in each harness** | **Tool definitions and results** |
| ![System prompt](docs/screenshots/system-prompt.en.webp) | ![Tools](docs/screenshots/tools.en.webp) |
| **Permissions, sandbox and hooks** | **A minimal harness** |
| ![Permissions](docs/screenshots/permissions.en.webp) | ![Mini](docs/screenshots/mini.en.webp) |

## How to use it

### Layout

- **Menu on the left**: pick a topic
- **Page in the middle**: steps ① ② ③ … Each experiment says what to expect before you run it (✓ succeeds / ✕ is refused) and summarizes the result afterwards. Failure cases are experiments too
- **Run console** on most pages: pick the harness (Claude Code / Codex CLI / pi), the prompt, the scripted scenario and how the LLM answers; the command line it will run inside the harness container is shown and editable. After the run: Sequence diagram / LLM requests / Harness output / stderr / Repository changes
- **HTTP trace on the right**: every LLM request (click to open the decoded request and answer) and, as notes, every tool execution the harness reported. Close it with the ⟩ tab
- **“LLM answers” in the header**: Script (the default; no key needed), Manual (you answer every request), Relay to the real API (needs `.env`)

### Your first 10 minutes

1. **The loop, turn by turn**: press Run. Five requests: read → run the tests → edit → run the tests → report. Click a row in the sequence diagram: the request contains the whole conversation, and only the last two items are new. Switch the tab to Codex CLI and pi and run again
2. **You are the model**: run in manual mode and answer the first request yourself with a tool call, then with text only. Then call a tool that does not exist and read the harness’s error message
3. **System prompt** and **Tool definitions and results**: see where each harness puts its instructions, the environment and the tools, and how big they are
4. **Permissions, sandbox and hooks**: run the same task in Claude Code’s default mode and in Codex’s read-only sandbox; the refusals come back to the model as tool results
5. **Context, caching and compaction**: make the model report an almost-full context window and read the summary prompt each harness sends
6. **A minimal harness**: read the ~100 lines and run them against the same gateway

### Tips

- The script answers each harness in its own tool names and argument shapes; when a step’s tool is not declared in the request, it says so in a text answer instead
- “Restore the demo repository first” (on by default) runs `git checkout . && git clean -fd` before each run; pages that need extra files (CLAUDE.md, a hook, an MCP config) create them right before the run and offer “Restore seed values”
- The script position advances per run and per conversation (main, sub-agent, summary). Your own terminal sessions share one position per harness; reset it under “Workspace and files”
- Slow the stream down (“Workspace and files” → stream delay) to watch the interactive screens type

### Common pitfalls

| Symptom | Cause and fix |
| --- | --- |
| A run never ends, the trace says “waiting for your answer” | The gateway is in Manual mode. Answer in the box at the bottom right, or switch “LLM answers” back to Script |
| “The scripted step wanted to call …, but this request does not declare that tool” | The harness did not offer that tool (e.g. Codex with gpt-6.2-sol, which moves tools into `additional_tools`). Expected; switch scenario or harness |
| Claude Code keeps retrying with 401 | Relay mode without `ANTHROPIC_API_KEY`: Claude Code retries 401 up to 10 times. Stop the run, add the key or switch back to Script |
| Codex commands fail with `bwrap: No permissions to create a new namespace` | The harness container lost `seccomp=unconfined` (see docker-compose.yml) |
| Something is off | “Workspace and files” → restore, or `docker compose down && docker compose up -d` |

## Menu

| Menu | What you can try |
| --- | --- |
| About this playground | Connection info, what a harness is, the cast, the three answer modes, suggested order |
| The loop, turn by turn | “Fix the failing test” in each harness: requests per turn, request growth, a model that claims “done” without doing anything |
| You are the model | Answer the harness’s requests yourself: tool calls, text, unknown tools, errors, a huge usage report |
| Wire formats and streaming | Hand-written requests in Anthropic Messages, OpenAI Responses and Chat Completions; the event streams; pi on all three |
| API errors and retries | 529 / 429 / 500 from the model side and each harness’s retry delays and limits |
| System prompt | Where each harness puts instructions and environment, sizes, what changes per request, Codex’s model-dependent prompt |
| Tool definitions and results | Tool catalogs, the same job in three shapes, result formats, unknown tools and bad arguments, parallel calls, truncation of long outputs |
| CLAUDE.md, AGENTS.md and skills | Which file each harness reads and where it lands in the request; skills listed by name and loaded on demand |
| Context, caching and compaction | Request growth, cache_control placement, summarization requests and the rebuilt history |
| Permissions, sandbox and hooks | Claude Code permission modes, Codex sandbox modes, pi without permissions, writing outside the workspace, a PreToolUse hook and a pi extension |
| Sub-agents | Claude Code’s Agent tool: a second conversation with its own prompt and tools, running in parallel |
| MCP and deferred tools | An MCP server in all three harnesses: deferred tool definitions, ToolSearch, codemode, the JSON-RPC log |
| Sessions and resume | Session files on disk and how resuming re-sends the history |
| Embedding (JSON output) | claude stream-json, codex exec --json and pi --mode json side by side |
| A minimal harness | The loop in ~100 lines, run against the same gateway, with switches to break it |
| LLM requests | Every captured request, decoded, and a comparison of any two |
| Workspace and files | The demo repository, the harnesses’ config files, git diff, reset, gateway settings |

## What the seed contains

| Path in the harness container | What |
| --- | --- |
| `/home/node/work/calc` | Demo repository (git): `src/calc.js` (`add()` returns `a - b`), `test/calc.test.js`, `npm test` = `node --test --test-isolation=none` |
| `~/.codex/config.toml` | `model = "gpt-5.5"`, provider `playground` → `http://playground:4000/openai/v1` (Responses), dummy key from `PLAYGROUND_API_KEY`, run id header from `PLAYGROUND_RUN_ID`, the model-migration notice marked as seen |
| `~/.pi/agent/models.json`, `settings.json` | Providers `playground` (Anthropic Messages), `pg-responses`, `pg-chat` → the gateway; default model `claude-opus-5-5`; project trust always; intro animation off |
| `~/.claude.json`, `~/.claude/settings.json` | Onboarding done, the dummy key approved; no settings |
| Environment | `ANTHROPIC_BASE_URL=http://playground:4000/anthropic`, `ANTHROPIC_API_KEY=sk-ant-playground-dummy`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `PI_OFFLINE=1` |
| `/opt/seed/extras` | `weather-mcp.mjs` (a tiny MCP server), `guard-extension.ts` (pi extension), `block-npm-test-hook.sh` (Claude Code hook) |

## How it works

```mermaid
flowchart LR
  B[Browser<br/>Playground UI :3200] -->|/api/runs, /api/fs, SSE| P[playground server<br/>Node 24]
  P -->|start / stop, stdout| R[runner :7070]
  subgraph H[harness container — internal network only]
    R --> C[claude] & X[codex] & I[pi]
  end
  C & X & I -->|/anthropic/v1/messages<br/>/openai/v1/responses<br/>/openai/v1/chat/completions| G[LLM gateway :4000<br/>in the playground server]
  G -->|script / manual| G
  G -.->|passthrough, key from .env| U[api.anthropic.com<br/>api.openai.com]
  P -->|trace, runs, pending requests| B
```

- The harness container is only on an internal docker network: the harnesses cannot reach the internet, so every model request goes through the gateway and nothing is hidden from the trace
- Runs started from the UI set `PLAYGROUND_RUN_ID` (Claude Code via `ANTHROPIC_CUSTOM_HEADERS`, Codex via `env_http_headers`, pi via a header in models.json), so the gateway can group requests per run and drive the script per run and conversation
- The script (`playground/server/scenarios.ts`) is a list of abstract steps mapped to each harness’s own tools; the encoder (`server/wire.ts`) produces the event streams of the three APIs
- Tool executions are read from the harnesses’ JSON output (`claude -p --output-format stream-json`, `codex exec --json`, `pi --mode json`) and drawn between the requests

## Behavior measured with Claude Code 2.1.341, Codex CLI 0.177.0 and pi 1.9.1

- First request for “hello”: Claude Code ≈ 50 KB (12 tool definitions, three system blocks — one is `x-anthropic-billing-header: cc_version=…` and changes every request — plus a mid-conversation `role: "system"` message with the environment), Codex ≈ 36 KB (no `instructions`; a 21,299-character developer message, skills and permission instructions, `<environment_context>`; 7 tools), pi ≈ 5.5 KB (one 2,358-character system block, 4 tools)
- In headless mode Claude Code introduces itself as “a Claude agent, built on Anthropic's Claude Agent SDK” and defaults to model `claude-opus-5-5` with `thinking: {type: "adaptive"}`
- Codex’s request depends on the model slug: with `gpt-6.2-sol` (its default) the first request is ≈ 57.5 KB, the tools move into an `additional_tools` input item, and the main tool is `exec`, which runs JavaScript in a V8 isolate
- Edits: Claude Code `Edit {file_path, old_string, new_string}`, Codex `apply_patch` (a custom tool with a Lark grammar; the model writes a patch), pi `edit {path, edits: [{oldText, newText}]}`
- Tool errors come back as tool results: `<tool_use_error>Error: No such tool available: NoSuchTool</tool_use_error>` (Claude Code), `unsupported call: no_such_tool` (Codex), `Tool nosuch not found` (pi)
- Claude Code `-p` default permissions: Bash `npm test` → “This command requires approval”; Edit → “Claude requested permissions to write to …, but you haven't granted it yet.”. Plan mode exits 1. Interactive auto mode cannot run its server-side safety check through a non-Anthropic gateway and asks you to approve each action instead
- Codex runs commands in bubblewrap; in a default docker container every command fails with `bwrap: No permissions to create a new namespace…`. With `-s read-only`, `apply_patch` → “approval request failed” (exec rejects approval requests). Without `-s`, exec’s sandbox follows project trust: in an untrusted directory it was read-only, in the seed’s trusted workspace workspace-write
- pi has no permission prompts; a 10-line extension (`pi.on("tool_call", …)`) can block calls, and Claude Code’s PreToolUse hook (exit 2) does the same with a shell script
- Long output (`seq 1 30000`, 165 KB): Claude Code saves it to a file and sends a 2 KB preview with the path, Codex keeps head and tail with “…32224 tokens truncated…”, pi keeps the last 2,000 lines with the log path
- MCP tools are deferred in all three: Claude Code lists them by name and loads them with ToolSearch (`tool_reference`), Codex lists a deferred namespace (`unsupported call` until discovered), pi exposes them through a `codemode` JavaScript tool
- Claude Code’s Agent tool starts sub-agents asynchronously: the parent keeps going while the sub-agent runs its own conversation (`cc_is_subagent=true`, a 3,639-character prompt, 5 tools); the report comes back as a `role: "system"` message
- Compaction: Claude Code sends “CRITICAL: Respond with TEXT ONLY…” and continues with “This session is being continued from a previous conversation that ran out of context…”; pi uses a separate “context summarization assistant” request; Codex sends “You are performing a CONTEXT CHECKPOINT COMPACTION…” with no tools
- Retries: Claude Code 529 → 0.5 s, 429 (retry-after 2) → 2.4 s, 500 → 2.4 s (max 10, also retries 401); Codex 429 → 2.0 s, 500 → 0.19 s, 503 → 0.37 s (5 retries); pi 2 s, 4 s, 8 s (3 attempts, ignores retry-after, does not retry 401)
- Resume re-sends the whole history from the harness’s own session file: `~/.claude/projects/…/<id>.jsonl`, `~/.codex/sessions/YYYY/MM/DD/rollout-….jsonl`, `~/.pi/agent/sessions/--home-node-work-calc--/….jsonl`

Relay mode (passthrough) was verified against a stand-in upstream, not against the real APIs.

## Development

```sh
docker compose up -d harness
cd playground && npm install
npm run check    # tsc (frontend + server)
npm run build    # Vite build into dist/ (the playground image runs `node server/index.ts` with dist/)
```

The playground server must reach the runner (`RUNNER_URL`, `http://harness:7070` inside compose) and the harnesses must reach the gateway at `http://playground:4000`, so the simplest loop is `docker compose up -d --build playground` after a change. `npm run dev` (Vite on :3200, server on :3201) works for UI work only if you make the runner reachable from the host.

| Path | What |
| --- | --- |
| `docker-compose.yml` | harness (internal network, seccomp/apparmor unconfined) + playground |
| `harness/Dockerfile` | Pinned harness versions, environment pointing at the gateway |
| `harness/runner/index.ts` | Starts harness processes, streams output, file / exec / reset / sessions API |
| `harness/seed/` | Demo repository, harness config files, MCP server, hook, pi extension |
| `playground/server/gateway.ts` | LLM gateway: recording, script / manual / passthrough |
| `playground/server/wire.ts` | Decoding requests and encoding answers for the three APIs |
| `playground/server/scenarios.ts` | The scripted model |
| `playground/server/mini.ts` | The minimal harness |
| `playground/src/pages/` | One file per page |

## Troubleshooting

- **Port 3200 in use**: change the left side of `127.0.0.1:3200:3200` in docker-compose.yml (and `PLAYGROUND_URL`)
- **Image pulls fail**: the Dockerfiles pull `node` images from `public.ecr.aws/docker/library` to avoid Docker Hub rate limits
- **The harness container is unhealthy**: `docker compose logs harness`

## License

[MIT](LICENSE). The harnesses are installed from npm at build time under their own licenses (Claude Code: proprietary; Codex CLI: Apache-2.0; pi: MIT) and are not included in this repository.
