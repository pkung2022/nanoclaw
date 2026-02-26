# OpenCode SDK Migration — Replace Claude Agent SDK

## TL;DR

> **Quick Summary**: Migrate NanoClaw's container agent from `@anthropic-ai/claude-agent-sdk` to `@opencode-ai/sdk`. The container architecture stays intact — we swap the SDK inside `container/agent-runner/`, update the Dockerfile to install the `opencode` Go binary, convert hooks to OpenCode plugins, and add a new `/abort` command for cancelling in-flight prompts.
>
> **Deliverables**:
>
> - Rewritten `container/agent-runner/src/index.ts` using OpenCode SDK
> - Updated `container/Dockerfile` with `opencode` binary installation
> - OpenCode config generation replacing `.claude/settings.json`
> - Plugin files for PreCompact archiving and Bash sanitization hooks
> - `/abort` command implementation
> - Migrated skill overlay files (add-gmail, x-integration)
> - Updated setup/verification scripts
> - Updated documentation (all 11 doc files)
>
> **Estimated Effort**: Large
> **Parallel Execution**: YES — 4 waves + validation phase + final verification
> **Critical Path**: Task 1 (validate assumptions) → Task 3 (Dockerfile) → Task 4 (config gen) → Task 6 (rewrite agent-runner) → Task 10 (host integration) → Task 14 (E2E AC verification)

---

## Context

### Original Request

User wants to switch NanoClaw from depending on `@anthropic-ai/claude-agent-sdk` (Claude Code) to `@opencode-ai/sdk` (OpenCode). Scope is "just replace the SDK dependency" — keep the existing container isolation architecture, swap the SDK inside the container.

### Interview Summary

**Key Discussions**:

- **Scope**: Replace SDK only, not full architectural migration. Container-per-group model stays.
- **Agent Teams**: Deferred to follow-up plan. Remove Team/Task tools from allowed tools.
- **Skill Overlay Files**: Include migration in this plan (add-gmail agent-runner, add-gmail container-runner, x-integration agent.ts).
- **Message Queuing**: Normal messages can queue during blocking `prompt()`, but implement `/abort` command to cancel current action.
- **OpenCode Architecture**: SDK spawns a Go binary server — `opencode` binary must be installed in container image.

**Research Findings**:

- OpenCode SDK's `createOpencode()` spawns a Go server process, creates HTTP client — works self-contained in container.
- `session.prompt()` blocks until complete (good for NanoClaw's output-marker pattern).
- Hooks are replaced by plugins (npm packages or local files — needs validation).
- MCP servers configured via `config.mcp` object, passed through `OPENCODE_CONFIG_CONTENT` env var.
- `yolo: true` bypasses all permission prompts (critical for headless container execution).
- Sessions persist server-side; resume by calling `prompt()` with same `sessionID`.

### Metis Review

**Identified Gaps** (addressed):

- **Mid-query IPC injection**: Claude's `MessageStream` pipes messages into active queries; OpenCode's blocking `prompt()` can't. Resolution: messages queue, `/abort` added.
- **Plugin packaging**: Local `.ts`/`.js` plugin files need validation (Assumption A9).
- **Transcript archival**: PreCompact hook uses Claude's JSONL transcript path; OpenCode uses SQLite. Archiving logic must be rewritten.
- **Container startup time**: Go binary adds latency — measured in Phase 0.
- **`resumeAt` (lastAssistantUuid)**: No OpenCode equivalent; sessions resume at latest message automatically.
- **10 assumptions** validated in Phase 0 before any production code changes.

---

## Work Objectives

### Core Objective

Replace all `@anthropic-ai/claude-agent-sdk` usage with `@opencode-ai/sdk` equivalents inside the container agent, while preserving the existing container isolation architecture, IPC protocol, and host-side orchestration.

### Concrete Deliverables

- `container/agent-runner/src/index.ts` — Rewritten to use OpenCode SDK
- `container/agent-runner/src/plugins/` — PreCompact and BashSanitize plugin files
- `container/agent-runner/package.json` — Dependency swap
- `container/Dockerfile` — `opencode` binary installation
- `src/container-runner.ts` — Config generation updated (`.claude/settings.json` → OpenCode config)
- `src/index.ts` — `/abort` command handling, env var updates
- `.claude/skills/add-gmail/modify/container/agent-runner/src/index.ts` — Migrated
- `.claude/skills/add-gmail/modify/src/container-runner.ts` — Migrated
- `.claude/skills/x-integration/agent.ts` — Migrated from Claude `tool()` to standard MCP tool definition
- `setup/verify.ts`, `setup/environment.test.ts` — Updated env var checks
- All 11 documentation files — Updated references

### Definition of Done

- [ ] `./container/build.sh` succeeds — container image builds cleanly
- [ ] Agent responds to a simple prompt inside container (AC1)
- [ ] IPC MCP tools work — `send_message` delivers to WhatsApp (AC2)
- [ ] Session resumption works — agent remembers previous conversation (AC3)
- [ ] PreCompact archiving works — conversation archived before context compaction (AC4)
- [ ] Bash environment sanitization works — secrets not leaked via `env`/`printenv` (AC5)
- [ ] Full WhatsApp message flow works end-to-end (AC7)
- [ ] `/abort` command cancels in-flight prompt (AC8)
- [ ] Zero references to `@anthropic-ai/claude-agent-sdk` or `@anthropic-ai/claude-code` remain
- [ ] All existing tests pass after migration

### Must Have

- OpenCode `session.prompt()` blocking call with full response extraction
- `yolo: true` permission bypass (no TTY in container)
- MCP server for IPC (`nanoclaw` MCP with `send_message`, `send_reaction`, `schedule_task`)
- Session persistence across multiple prompts to same group
- PreCompact-equivalent archiving before context window compaction
- Bash environment variable sanitization (secrets not in `env` output)
- `/abort` command to cancel in-flight agent execution
- Skill overlay files migrated (add-gmail, x-integration)

### Must NOT Have (Guardrails)

- **DO NOT** change IPC MCP protocol (`ipc-mcp-stdio.ts` tool names, parameters, response format)
- **DO NOT** change container mount paths (`/workspace/{group}`, `/workspace/ipc`, etc.)
- **DO NOT** change stdout output format (`OUTPUT_START_MARKER` / `OUTPUT_END_MARKER` pairs)
- **DO NOT** change host-side orchestration logic in `src/index.ts` (except `/abort` command addition and env var name updates)
- **DO NOT** add new dependencies on the host side (all changes inside container)
- **DO NOT** implement Agent Teams support (deferred to follow-up)
- **DO NOT** over-abstract — no "SDKAdapter" pattern, no unnecessary interfaces. Direct OpenCode API calls.
- **DO NOT** add excessive comments or JSDoc beyond what exists currently
- **DO NOT** change the `MessageStream` → queue behavior for normal messages — only `/abort` gets special handling
- **DO NOT** modify `container/agent-runner/src/ipc-mcp-stdio.ts` — it's a standard MCP server, SDK-agnostic

---

## Verification Strategy (MANDATORY)

> **ZERO HUMAN INTERVENTION** — ALL verification is agent-executed. No exceptions.
> Acceptance criteria requiring "user manually tests/confirms" are FORBIDDEN.

### Test Decision

- **Infrastructure exists**: YES — `setup/environment.test.ts`, `setup/register.test.ts` exist (bun test)
- **Automated tests**: Tests-after — update existing tests to reflect new env var names, add new tests for `/abort`
- **Framework**: `bun test`
- **Test scope**: Update existing setup tests + add container smoke test script

### QA Policy

Every task MUST include agent-executed QA scenarios (see TODO template below).
Evidence saved to `.sisyphus/evidence/task-{N}-{scenario-slug}.{ext}`.

- **Container build**: Use Bash — `./container/build.sh` exit code + image inspection
- **Agent execution**: Use Bash — `docker run` with test prompt, capture stdout
- **IPC verification**: Use Bash — run container with mock IPC, check message delivery
- **API/Backend**: Use Bash (curl) — test OpenCode server health endpoint inside container
- **Host integration**: Use Bash — full `npm run dev` smoke test with WhatsApp

### Acceptance Criteria (AC1–AC8)

| ID  | Criterion             | Verification Method                                                      |
| --- | --------------------- | ------------------------------------------------------------------------ |
| AC1 | Basic agent execution | Docker run with simple prompt → response between OUTPUT markers          |
| AC2 | IPC MCP tools work    | Send `send_message` via IPC → verify delivery in mock                    |
| AC3 | Session resumption    | Two sequential prompts to same session → agent remembers context         |
| AC4 | PreCompact archiving  | Trigger compaction → verify archive file created                         |
| AC5 | Bash sanitization     | Run `env` in agent bash → verify `ANTHROPIC_API_KEY` not visible         |
| AC6 | Container build       | `./container/build.sh` exits 0, image < 2GB                              |
| AC7 | Host integration      | WhatsApp message → agent response → WhatsApp reply                       |
| AC8 | Abort handling        | Send `/abort` during active prompt → prompt cancelled, confirmation sent |

---

## Execution Strategy

### Parallel Execution Waves

```
Wave 0 (Validate — MUST complete before ANY code changes):
├── Task 1: Assumption validation spike (Docker + OpenCode binary + SDK proof-of-concept)
│
Wave 1 (Scaffold — foundation changes, 5 parallel after validation):
├── Task 2: Update package.json + install OpenCode SDK
├── Task 3: Update Dockerfile (opencode binary + cleanup)
├── Task 4: Create OpenCode config generation in container-runner.ts
├── Task 5: Create plugin files (PreCompact + BashSanitize)
├── Task 6: Stub /abort command in host-side src/index.ts
│
Wave 2 (Core Migration — primary rewrite, 4 parallel):
├── Task 7: Rewrite agent-runner/src/index.ts (main migration)
├── Task 8: Migrate add-gmail skill overlay (agent-runner + container-runner)
├── Task 9: Migrate x-integration skill overlay (agent.ts)
├── Task 10: Update setup/verify scripts + tests
│
Wave 3 (Integration + Polish — 4 parallel):
├── Task 11: Wire /abort command end-to-end (host → container abort)
├── Task 12: Update host-side env var references + container-runner.ts
├── Task 13: Update all documentation files (11 files)
├── Task 14: Integration testing — run AC1-AC8 verification suite
│
Wave FINAL (After ALL tasks — independent review, 4 parallel):
├── Task F1: Plan compliance audit (oracle)
├── Task F2: Code quality review (unspecified-high)
├── Task F3: Real manual QA (unspecified-high)
└── Task F4: Scope fidelity check (deep)

Critical Path: Task 1 → Task 3 → Task 7 → Task 12 → Task 14 → F1-F4
Parallel Speedup: ~60% faster than sequential
Max Concurrent: 5 (Wave 1)
```

### Dependency Matrix

| Task  | Depends On        | Blocks                         | Wave  |
| ----- | ----------------- | ------------------------------ | ----- |
| 1     | —                 | 2,3,4,5,6,7,8,9,10,11,12,13,14 | 0     |
| 2     | 1                 | 7,8,9                          | 1     |
| 3     | 1                 | 7,14                           | 1     |
| 4     | 1                 | 7,8,12                         | 1     |
| 5     | 1                 | 7                              | 1     |
| 6     | 1                 | 11                             | 1     |
| 7     | 2,3,4,5           | 11,12,14                       | 2     |
| 8     | 2,4               | 14                             | 2     |
| 9     | 2                 | 14                             | 2     |
| 10    | 1                 | 14                             | 2     |
| 11    | 6,7               | 14                             | 3     |
| 12    | 4,7               | 14                             | 3     |
| 13    | 1                 | 14                             | 3     |
| 14    | 7,8,9,10,11,12,13 | F1-F4                          | 3     |
| F1-F4 | 14                | —                              | FINAL |

### Agent Dispatch Summary

- **Wave 0**: **1 task** — T1 → `deep`
- **Wave 1**: **5 tasks** — T2 → `quick`, T3 → `quick`, T4 → `unspecified-high`, T5 → `deep`, T6 → `quick`
- **Wave 2**: **4 tasks** — T7 → `deep`, T8 → `unspecified-high`, T9 → `unspecified-high`, T10 → `quick`
- **Wave 3**: **4 tasks** — T11 → `deep`, T12 → `unspecified-high`, T13 → `writing`, T14 → `deep`
- **Wave FINAL**: **4 tasks** — F1 → `oracle`, F2 → `unspecified-high`, F3 → `unspecified-high`, F4 → `deep`

---

## TODOs


- [ ] 1. Assumption Validation Spike — Prove OpenCode SDK works in Docker container

  **What to do**:
  - Create a temporary `container/agent-runner/spike/` directory with a minimal Node.js script
  - Install `opencode` Go binary in a `node:22-slim` Docker image using `curl -fsSL https://opencode.ai/install | bash`
  - Write a script that calls `createOpencode({ config: { yolo: true } })` → `client.session.create()` → `client.session.prompt()` with a simple "Say hello" prompt
  - Validate ALL 10 assumptions:
    - A1: `opencode` binary runs in `node:22-slim` (glibc compatible)
    - A2: `OPENCODE_CONFIG_CONTENT` env var accepts full config JSON
    - A3: `yolo: true` fully bypasses permission prompts with no TTY
    - A4: `session.prompt()` returns complete response synchronously
    - A5: MCP stdio transport works via `config.mcp` object
    - A6: `ANTHROPIC_API_KEY` env var is recognized by OpenCode
    - A7: OpenCode built-in system prompt includes adequate tool-use instructions (check response quality)
    - A8: Auto-update can be disabled (`OPENCODE_DISABLE_AUTOUPDATE=true` or config)
    - A9: Plugin hooks can load from local `.ts`/`.js` files (not just npm packages)
    - A10: `directory` parameter on `session.create()` sets the working directory correctly
  - Measure container startup time (Go binary + SDK init) and document
  - Record results in `.sisyphus/evidence/task-1-assumption-results.md`
  - Clean up spike directory after validation (or keep as reference if useful)

  **Must NOT do**:
  - Don't start modifying production files based on spike results
  - Don't install OpenCode in the main Dockerfile yet
  - Don't over-engineer the spike — minimal throwaway code only

  **Recommended Agent Profile**:
  - **Category**: `deep`
    - Reason: Requires careful investigation, Docker troubleshooting, and methodical validation of 10 assumptions
  - **Skills**: []
    - No special skills needed — standard bash/docker operations
  - **Skills Evaluated but Omitted**:
    - `playwright`: No browser interaction needed

  **Parallelization**:
  - **Can Run In Parallel**: NO
  - **Parallel Group**: Wave 0 (solo — must complete before everything else)
  - **Blocks**: Tasks 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14
  - **Blocked By**: None (can start immediately)

  **References**:

  **Pattern References**:
  - `container/Dockerfile:1-68` — Current Dockerfile showing `node:22-slim` base image, npm global installs, user setup, and entrypoint. Line 33: `npm install -g agent-browser @anthropic-ai/claude-code` is the install pattern to replace.
  - `container/agent-runner/src/index.ts:1-30` — Current SDK imports showing what needs to be replaced
  - `container/agent-runner/package.json` — Current dependency on `@anthropic-ai/claude-agent-sdk: ^0.2.34`

  **API/Type References**:
  - OpenCode SDK `createOpencode()`: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/sdk/js/src/v2/index.ts` — Entry point that spawns server + creates client
  - OpenCode SDK `session.prompt()`: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/sdk/js/src/v2/gen/sdk.gen.ts` — Session API with `create()`, `prompt()`, `promptAsync()`
  - OpenCode server spawn: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/sdk/js/src/v2/server.ts` — Shows how Go binary is spawned, port allocation, health check
  - OpenCode config schema: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/opencode/src/config/config.ts` — Full config type definition including `yolo`, `mcp`, `permission`, `instructions`
  - OpenCode example: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/sdk/js/example/example.ts` — Official usage example

  **External References**:
  - OpenCode install: `https://opencode.ai/install` — Installation script for Go binary
  - OpenCode plugin SDK: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/plugin/src/index.ts` — Plugin type definitions and hook names

  **WHY Each Reference Matters**:
  - Dockerfile: Need to understand current image structure to know where to insert `opencode` binary install
  - `createOpencode()` source: Need to understand what it actually does (spawns Go binary, waits for HTTP) to troubleshoot startup issues
  - Config schema: Need to know exact key names and types for `yolo`, `mcp`, `permission` etc.
  - Plugin SDK: Need to verify local file loading for A9 assumption

  **Acceptance Criteria**:
  - [ ] All 10 assumptions validated with PASS/FAIL result documented
  - [ ] Container builds successfully with OpenCode binary
  - [ ] `session.prompt()` returns a response to "Say hello"
  - [ ] Results recorded in `.sisyphus/evidence/task-1-assumption-results.md`
  - [ ] Any FAIL results have documented workarounds or blockers identified

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: OpenCode binary installs and runs in node:22-slim
    Tool: Bash
    Preconditions: Docker available, ANTHROPIC_API_KEY set in environment
    Steps:
      1. docker build -f spike/Dockerfile -t opencode-spike .
      2. docker run --rm opencode-spike opencode version
      3. Assert exit code 0 and version string in output
    Expected Result: Version string like "opencode vX.Y.Z" printed to stdout
    Failure Indicators: "not found", "GLIBC" errors, non-zero exit code
    Evidence: .sisyphus/evidence/task-1-binary-install.txt

  Scenario: session.prompt() returns response with yolo:true
    Tool: Bash
    Preconditions: Container built from above, ANTHROPIC_API_KEY available
    Steps:
      1. docker run --rm -e ANTHROPIC_API_KEY=$ANTHROPIC_API_KEY opencode-spike node spike.js
      2. Parse stdout for JSON response from prompt()
      3. Assert response contains non-empty text content
    Expected Result: JSON response with `parts` array containing at least one `TextPart` with non-empty `text`
    Failure Indicators: Timeout (>60s), permission prompt appearing, empty response, connection refused
    Evidence: .sisyphus/evidence/task-1-prompt-response.txt

  Scenario: MCP server configuration works via config object
    Tool: Bash
    Preconditions: Container built, test MCP server script available
    Steps:
      1. Create minimal MCP server that exposes one tool
      2. Configure via config.mcp object in createOpencode()
      3. Prompt agent to use the MCP tool
      4. Assert tool was called and response includes tool result
    Expected Result: Agent successfully invokes MCP tool and incorporates result
    Failure Indicators: "MCP server not found", tool not available, connection timeout
    Evidence: .sisyphus/evidence/task-1-mcp-config.txt
  ```

  **Commit**: NO (spike code — may be discarded)

- [ ] 2. Update package.json — Swap SDK dependency

  **What to do**:
  - In `container/agent-runner/package.json`, replace `"@anthropic-ai/claude-agent-sdk": "^0.2.34"` with `"@opencode-ai/sdk": "latest"` (pin to specific version found in Task 1)
  - Remove any other `@anthropic-ai/*` dependencies if present
  - Run `npm install` (or `bun install`) inside the agent-runner directory to verify resolution
  - Verify `node_modules/@opencode-ai/sdk` exists and contains expected exports

  **Must NOT do**:
  - Don't update host-side `package.json` — OpenCode SDK is container-only
  - Don't add unnecessary new dependencies

  **Recommended Agent Profile**:
  - **Category**: `quick`
    - Reason: Single file edit + install verification — trivial task
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - None — too simple for specialized skills

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 1 (with Tasks 3, 4, 5, 6)
  - **Blocks**: Tasks 7, 8, 9
  - **Blocked By**: Task 1

  **References**:

  **Pattern References**:
  - `container/agent-runner/package.json` — Current file with `@anthropic-ai/claude-agent-sdk` dependency

  **API/Type References**:
  - OpenCode SDK npm: `@opencode-ai/sdk` — The replacement package
  - Version from Task 1 results — Pin to validated version

  **WHY Each Reference Matters**:
  - package.json: Direct edit target — need to see current dependency structure
  - Task 1 results: Version pinning based on what was validated

  **Acceptance Criteria**:
  - [ ] `package.json` contains `@opencode-ai/sdk` and no `@anthropic-ai/*` packages
  - [ ] `npm install` succeeds with exit code 0
  - [ ] `node -e "require('@opencode-ai/sdk')"` succeeds inside agent-runner dir

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: SDK dependency resolves correctly
    Tool: Bash
    Preconditions: Task 1 completed, npm available
    Steps:
      1. cat container/agent-runner/package.json | grep -c "claude-agent-sdk"
      2. Assert count is 0
      3. cat container/agent-runner/package.json | grep "@opencode-ai/sdk"
      4. Assert line exists with version
      5. cd container/agent-runner && npm install
      6. Assert exit code 0
    Expected Result: No Claude references, OpenCode SDK installed, node_modules populated
    Failure Indicators: Unresolved peer deps, 404 on npm registry, remaining claude refs
    Evidence: .sisyphus/evidence/task-2-package-install.txt
  ```

  **Commit**: YES (groups with Wave 1)
  - Message: `build(container): scaffold opencode sdk migration`
  - Files: `container/agent-runner/package.json`
  - Pre-commit: `npm install` in agent-runner

- [ ] 3. Update Dockerfile — Install OpenCode binary, remove Claude Code

  **What to do**:
  - Replace line 33 (`npm install -g agent-browser @anthropic-ai/claude-code`) with:
    - Keep `npm install -g agent-browser`
    - Add `curl -fsSL https://opencode.ai/install | bash` (or validated install method from Task 1)
    - Ensure `opencode` binary is on PATH for the `node` user
  - Remove any `CLAUDE_CODE_*` environment variable declarations if present in Dockerfile
  - Add `OPENCODE_DISABLE_AUTOUPDATE=true` environment variable
  - Verify the image still builds under the size limit

  **Must NOT do**:
  - Don't change the base image (`node:22-slim`)
  - Don't change the user setup (`node` user, `/home/node/` structure)
  - Don't change the entrypoint or CMD
  - Don't change mount point paths

  **Recommended Agent Profile**:
  - **Category**: `quick`
    - Reason: Single file edit with clear before/after — straightforward Docker changes
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - None — simple Dockerfile editing

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 1 (with Tasks 2, 4, 5, 6)
  - **Blocks**: Tasks 7, 14
  - **Blocked By**: Task 1 (need validated install method)

  **References**:

  **Pattern References**:
  - `container/Dockerfile:1-68` — Full Dockerfile. Key lines: 33 (global installs), 16-20 (user setup), 38-46 (workdir + npm install), 62-68 (entrypoint)
  - Task 1 evidence — Validated install command for OpenCode binary

  **External References**:
  - OpenCode install script: `https://opencode.ai/install` — May need to inspect what it does (installs to `/usr/local/bin`? `/home/node/.local/bin`?)

  **WHY Each Reference Matters**:
  - Dockerfile: Direct edit target — must understand layer structure to minimize image size
  - Task 1 evidence: Exact install command that was validated to work in `node:22-slim`

  **Acceptance Criteria**:
  - [ ] Dockerfile has no references to `@anthropic-ai/claude-code`
  - [ ] `./container/build.sh` succeeds with exit code 0
  - [ ] `docker run --rm <image> opencode version` prints version string
  - [ ] `docker run --rm <image> which opencode` returns a valid path
  - [ ] Image size is reasonable (< 2GB)

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: Container builds and has opencode binary
    Tool: Bash
    Preconditions: Docker available
    Steps:
      1. ./container/build.sh 2>&1
      2. Assert exit code 0
      3. docker run --rm nanoclaw-agent opencode version
      4. Assert output contains version string
      5. docker images nanoclaw-agent --format '{{.Size}}'
      6. Assert size < 2GB
    Expected Result: Build succeeds, binary accessible, image reasonably sized
    Failure Indicators: Build failure, binary not found, image > 2GB
    Evidence: .sisyphus/evidence/task-3-container-build.txt

  Scenario: Claude Code binary is removed
    Tool: Bash
    Preconditions: Container built
    Steps:
      1. docker run --rm nanoclaw-agent which claude 2>&1
      2. Assert exit code non-zero (not found)
      3. grep -c "claude-code" container/Dockerfile
      4. Assert count is 0
    Expected Result: No claude binary in container, no references in Dockerfile
    Failure Indicators: claude binary still present, Dockerfile still references it
    Evidence: .sisyphus/evidence/task-3-claude-removed.txt
  ```

  **Commit**: YES (groups with Wave 1)
  - Message: `build(container): scaffold opencode sdk migration`
  - Files: `container/Dockerfile`
  - Pre-commit: `./container/build.sh`

- [ ] 4. Create OpenCode Config Generation in container-runner.ts

  **What to do**:
  - In `src/container-runner.ts`, replace the `.claude/settings.json` generation logic with OpenCode config generation
  - Current pattern (lines ~200-230): writes `{ permissions: { allow: [...], deny: [...] }, mcpServers: {...} }` to `.claude/settings.json` inside the group workspace before container launch
  - New pattern: Generate an OpenCode config object that will be passed via `OPENCODE_CONFIG_CONTENT` env var to the container
  - Config object structure:
    ```json
    {
      "yolo": true,
      "mcp": {
        "nanoclaw": {
          "type": "local",
          "command": "node",
          "args": ["/workspace/agent-runner/src/ipc-mcp-stdio.ts"],
          "env": { "NANOCLAW_CHAT_JID": "...", "NANOCLAW_GROUP_FOLDER": "...", "NANOCLAW_IS_MAIN": "..." }
        }
      },
      "permission": { "*": "allow" },
      "instructions": ["/workspace/global/AGENTS.md"]
    }
    ```
  - Replace `CLAUDE_CODE_OAUTH_TOKEN` env var with appropriate OpenCode auth env var
  - Replace `ANTHROPIC_API_KEY` passthrough (keep same env var name — OpenCode uses it too)
  - Remove `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` env var (deferred feature)
  - Remove `CLAUDE_CODE_MAX_OUTPUT_TOKENS` env var (find OpenCode equivalent or remove)
  - Stop writing `.claude/settings.json` file — all config goes through env var
  - Stop mounting `/home/node/.claude` directory — no longer needed

  **Must NOT do**:
  - Don't change the container spawn mechanism (Docker/Apple Container CLI calls)
  - Don't change mount paths for group workspaces (`/workspace/{group}`, `/workspace/ipc`, etc.)
  - Don't change the IPC MCP server path or protocol
  - Don't add Agent Teams tools back

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
    - Reason: Significant refactoring of config generation logic with multiple interrelated changes, but straightforward once patterns are understood
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - None — this is standard TypeScript refactoring

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 1 (with Tasks 2, 3, 5, 6)
  - **Blocks**: Tasks 7, 8, 12
  - **Blocked By**: Task 1 (need validated config schema)

  **References**:

  **Pattern References**:
  - `src/container-runner.ts:85-254` — Container spawn logic including environment variable setup, `.claude/settings.json` generation, mount path configuration, and `readSecrets()` call
  - `src/container-runner.ts:116-122` — `CLAUDE_CODE_*` environment variables being set
  - `src/container-runner.ts:140` — `/home/node/.claude` mount (to be removed)
  - `src/container-runner.ts:198` — `readEnvFile(['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'])` call

  **API/Type References**:
  - OpenCode config schema: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/opencode/src/config/config.ts` — Full type definition for config object passed via `OPENCODE_CONFIG_CONTENT`
  - `OPENCODE_CONFIG_CONTENT` handling: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/sdk/js/src/v2/server.ts` — Shows env var being set to `JSON.stringify(options.config)`

  **WHY Each Reference Matters**:
  - container-runner.ts lines 85-254: This is the primary edit target — all config generation and env var setup lives here
  - OpenCode config schema: Must generate valid config object matching this schema exactly
  - Server.ts: Shows how `OPENCODE_CONFIG_CONTENT` is used so we know exactly what to serialize

  **Acceptance Criteria**:
  - [ ] No `CLAUDE_CODE_*` env vars set in container spawn (except `ANTHROPIC_API_KEY` which stays)
  - [ ] `OPENCODE_CONFIG_CONTENT` env var contains valid JSON config
  - [ ] No `.claude/settings.json` file written to workspace
  - [ ] No `/home/node/.claude` mount in container config
  - [ ] `npm run build` succeeds (TypeScript compiles)

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: Config generation produces valid OpenCode config JSON
    Tool: Bash
    Preconditions: Source code updated, npm run build succeeds
    Steps:
      1. grep -n "OPENCODE_CONFIG_CONTENT" src/container-runner.ts
      2. Assert at least one line found
      3. grep -n "CLAUDE_CODE_" src/container-runner.ts
      4. Assert zero lines found (except comments explaining removal)
      5. grep -n "settings.json" src/container-runner.ts
      6. Assert zero lines found (except comments)
      7. npm run build
      8. Assert exit code 0
    Expected Result: Config env var present, no Claude refs, builds clean
    Failure Indicators: Claude env vars still present, settings.json still written, TS errors
    Evidence: .sisyphus/evidence/task-4-config-gen.txt

  Scenario: Config JSON structure is valid
    Tool: Bash
    Preconditions: Updated code
    Steps:
      1. Add temporary console.log to container-runner to print generated config
      2. Run with a test group, capture the JSON output
      3. Validate JSON with node -e "JSON.parse(...)"
      4. Assert config has `yolo: true`, `mcp.nanoclaw` section, `permission` section
      5. Remove temporary console.log
    Expected Result: Valid JSON with all required fields
    Failure Indicators: Invalid JSON, missing required fields
    Evidence: .sisyphus/evidence/task-4-config-structure.txt
  ```

  **Commit**: YES (groups with Wave 1)
  - Message: `build(container): scaffold opencode sdk migration`
  - Files: `src/container-runner.ts`
  - Pre-commit: `npm run build`

- [ ] 5. Create Plugin Files — PreCompact archiving + Bash sanitization

  **What to do**:
  - Create `container/agent-runner/src/plugins/` directory
  - Create `container/agent-runner/src/plugins/pre-compact.ts`:
    - Replaces `createPreCompactHook()` from current `index.ts` (lines ~88-170)
    - Current behavior: When context compaction triggers, reads Claude's JSONL transcript file, appends it to `groups/{name}/transcripts/` archive, then allows compaction to proceed
    - OpenCode equivalent: Use the `experimental.session.compacting` plugin hook
    - Key difference: OpenCode stores conversation in SQLite, not JSONL. The plugin needs to extract conversation history from the session (via `client.session.get()` or similar) before compaction
    - Must preserve the archiving format — write to same `transcripts/` directory with timestamp-based filenames
  - Create `container/agent-runner/src/plugins/bash-sanitize.ts`:
    - Replaces `createSanitizeBashHook()` from current `index.ts` (lines ~172-220)
    - Current behavior: `PreToolUse` hook that intercepts Bash tool calls and prepends environment sanitization commands to prevent secrets from leaking via `env`/`printenv`
    - OpenCode equivalent: Use `tool.execute.before` plugin hook (or `shell.env` hook if available)
    - The sanitization logic itself stays the same — unset `ANTHROPIC_API_KEY` and other `SECRET_ENV_VARS` before bash execution
    - Must handle the same `SECRET_ENV_VARS` list from current code
  - Export both plugins from `container/agent-runner/src/plugins/index.ts`
  - Ensure plugins conform to OpenCode Plugin type definition

  **Must NOT do**:
  - Don't change the transcript archive file format or directory structure
  - Don't change which env vars are considered secrets (`SECRET_ENV_VARS` list)
  - Don't add unnecessary abstractions — plugins should be simple and direct
  - Don't wire plugins into index.ts yet — that's Task 7

  **Recommended Agent Profile**:
  - **Category**: `deep`
    - Reason: Requires understanding both Claude hook patterns AND OpenCode plugin API, plus careful transcript format migration. Creative problem-solving needed for JSONL→SQLite difference.
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - None — requires deep code understanding, not specialized tools

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 1 (with Tasks 2, 3, 4, 6)
  - **Blocks**: Task 7
  - **Blocked By**: Task 1 (need validated plugin loading mechanism)

  **References**:

  **Pattern References**:
  - `container/agent-runner/src/index.ts:88-170` — `createPreCompactHook()` function — reads JSONL transcript, archives to `transcripts/` dir with ISO timestamp filename, handles errors gracefully
  - `container/agent-runner/src/index.ts:172-220` — `createSanitizeBashHook()` function — intercepts Bash calls, prepends `unset` commands for `SECRET_ENV_VARS`, returns modified tool input
  - `container/agent-runner/src/index.ts:20-28` — `SECRET_ENV_VARS` constant array listing all env vars to sanitize
  - `container/agent-runner/src/index.ts:1-18` — Current imports from `@anthropic-ai/claude-agent-sdk` (HookCallback, PreCompactHookInput, PreToolUseHookInput)

  **API/Type References**:
  - OpenCode plugin SDK: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/plugin/src/index.ts` — `Plugin` type definition, `Hooks` interface with hook names like `experimental.session.compacting`, `tool.execute.before`, `shell.env`
  - OpenCode Slack plugin: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/slack/src/index.ts` — Real-world plugin example showing structure and hook usage

  **WHY Each Reference Matters**:
  - Current hook functions: Must replicate exact behavior — archive format, secret list, error handling
  - Plugin SDK types: Must conform to OpenCode's Plugin interface for correct wiring
  - Slack plugin: Real-world pattern to follow for plugin file structure

  **Acceptance Criteria**:
  - [ ] `container/agent-runner/src/plugins/pre-compact.ts` exists and exports a Plugin-conformant object
  - [ ] `container/agent-runner/src/plugins/bash-sanitize.ts` exists and exports a Plugin-conformant object
  - [ ] `container/agent-runner/src/plugins/index.ts` barrel export exists
  - [ ] Both plugins match OpenCode Plugin type signature
  - [ ] `npx tsc --noEmit` passes in agent-runner directory

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: Plugin files compile and export correct types
    Tool: Bash
    Preconditions: OpenCode SDK installed (Task 2), plugin files created
    Steps:
      1. cd container/agent-runner && npx tsc --noEmit
      2. Assert exit code 0
      3. node -e "const p = require('./src/plugins'); console.log(Object.keys(p))"
      4. Assert output contains both plugin names
    Expected Result: TypeScript compiles, both plugins exported
    Failure Indicators: Type errors, missing exports, import resolution failures
    Evidence: .sisyphus/evidence/task-5-plugin-compile.txt

  Scenario: PreCompact plugin has archiving logic
    Tool: Bash
    Preconditions: Plugin file created
    Steps:
      1. grep -n "transcripts" container/agent-runner/src/plugins/pre-compact.ts
      2. Assert references to transcript archiving directory exist
      3. grep -n "compacting" container/agent-runner/src/plugins/pre-compact.ts
      4. Assert hook name reference exists
    Expected Result: Plugin contains transcript archiving logic with correct hook
    Failure Indicators: Missing archiving logic, wrong hook name
    Evidence: .sisyphus/evidence/task-5-precompact-logic.txt

  Scenario: BashSanitize plugin unsets secret env vars
    Tool: Bash
    Preconditions: Plugin file created
    Steps:
      1. grep -n "SECRET_ENV_VARS\|ANTHROPIC_API_KEY\|unset" container/agent-runner/src/plugins/bash-sanitize.ts
      2. Assert references to secret variable sanitization exist
      3. grep -n "tool.execute\|shell.env" container/agent-runner/src/plugins/bash-sanitize.ts
      4. Assert correct hook name referenced
    Expected Result: Plugin sanitizes bash environment, uses correct OpenCode hook
    Failure Indicators: Missing unset logic, wrong hook name, missing SECRET_ENV_VARS
    Evidence: .sisyphus/evidence/task-5-bashsanitize-logic.txt
  ```

  **Commit**: YES (groups with Wave 1)
  - Message: `build(container): scaffold opencode sdk migration`
  - Files: `container/agent-runner/src/plugins/pre-compact.ts`, `container/agent-runner/src/plugins/bash-sanitize.ts`, `container/agent-runner/src/plugins/index.ts`
  - Pre-commit: `npx tsc --noEmit` in agent-runner

- [ ] 6. Stub /abort Command in Host-Side src/index.ts

  **What to do**:
  - Add `/abort` as a recognized command in the message handling loop in `src/index.ts`
  - When `/abort` is received:
    - Check if there's an active agent container running for this group
    - If yes: set an abort flag/signal that the container runner can check
    - If no: respond "No active task to abort"
    - Send confirmation reaction/message
  - Implementation approach: Add an `AbortController` per-group in the group state, passed to the container runner
  - The actual container kill/abort logic will be wired in Task 11 — this task only stubs the command recognition and flag mechanism
  - Consider: should `/abort` work from any group, or only from main? (Recommend: from the group where the agent is running)

  **Must NOT do**:
  - Don't implement the actual container abort mechanism yet (Task 11)
  - Don't change the message polling loop structure
  - Don't add new host-side npm dependencies

  **Recommended Agent Profile**:
  - **Category**: `quick`
    - Reason: Adding a command handler to an existing switch/if block — small, focused change
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - None — simple code addition

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 1 (with Tasks 2, 3, 4, 5)
  - **Blocks**: Task 11
  - **Blocked By**: Task 1 (need to understand abort mechanism feasibility)

  **References**:

  **Pattern References**:
  - `src/index.ts` — Main orchestrator. Look for existing command handling patterns (how are other special messages/commands processed?). The polling loop and group state management are here.
  - `src/container-runner.ts:85-254` — Container spawn logic — need to understand what handle/reference is available for a running container to know how abort will work

  **API/Type References**:
  - `AbortController` (Node.js built-in) — Standard abort mechanism
  - OpenCode SDK `server.close()` — From `createOpencode()` return value, kills the Go process

  **WHY Each Reference Matters**:
  - index.ts: Need to understand command processing flow to add `/abort` correctly
  - container-runner.ts: Need to know what references exist for running containers (PID, Docker container ID, etc.)

  **Acceptance Criteria**:
  - [ ] `/abort` recognized as a special command in message handling
  - [ ] Abort flag/AbortController created per-group in state
  - [ ] "No active task" response when no agent is running
  - [ ] `npm run build` succeeds

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: /abort command is recognized
    Tool: Bash
    Preconditions: Source updated, built successfully
    Steps:
      1. grep -n "/abort\|abort" src/index.ts
      2. Assert command handling logic exists
      3. grep -n "AbortController\|abortController\|abort" src/index.ts
      4. Assert abort mechanism is stubbed
      5. npm run build
      6. Assert exit code 0
    Expected Result: /abort command recognized, abort mechanism stubbed, builds clean
    Failure Indicators: Command not recognized, no abort mechanism, TS errors
    Evidence: .sisyphus/evidence/task-6-abort-stub.txt
  ```

  **Commit**: YES (groups with Wave 1)
  - Message: `build(container): scaffold opencode sdk migration`
  - Files: `src/index.ts`
  - Pre-commit: `npm run build`

- [ ] 7. Rewrite agent-runner/src/index.ts — Core SDK Migration

  **What to do**:
  This is the PRIMARY migration task. Rewrite `container/agent-runner/src/index.ts` to use OpenCode SDK instead of Claude Agent SDK.

  **Import changes:**
  - Remove: `import { query, HookCallback, PreCompactHookInput, PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk'`
  - Add: `import { createOpencode } from '@opencode-ai/sdk'`
  - Add: Plugin imports from `./plugins/`

  **Remove MessageStream class (lines ~30-86):**
  - Current: Custom `MessageStream` implements `AsyncIterable<SDKUserMessage>` to pipe IPC messages into active `query()` call
  - New: Not needed. Messages queue naturally since `session.prompt()` blocks until complete. Next message processed after current prompt finishes.

  **Remove createPreCompactHook and createSanitizeBashHook functions (lines ~88-220):**
  - These are replaced by plugin files from Task 5

  **Rewrite runQuery function (lines ~400-530):**
  - Current pattern:
    ```typescript
    for await (const message of query({ prompt: stream, options: { ... } })) {
      if (message.type === 'assistant') { lastResponse = message; }
    }
    ```
  - New pattern:
    ```typescript
    const { client, server } = await createOpencode({
      config: JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}'),
    });
    const session = sessionId
      ? { data: { id: sessionId } }
      : await client.session.create({ directory: '/workspace/group' });
    const result = await client.session.prompt({
      sessionID: session.data.id,
      parts: [{ type: 'text', text: prompt }],
      system: systemPrompt,
    });
    // Extract response from result.data.parts
    ```
  - Handle session ID persistence: store `session.data.id` for resume on next message
  - Handle response extraction: map `result.data.parts` to output text
  - Preserve OUTPUT_START_MARKER / OUTPUT_END_MARKER stdout format

  **Update main() function (lines ~530-588):**
  - Remove `MessageStream` instantiation
  - Parse `OPENCODE_CONFIG_CONTENT` env var for config
  - Pass `AbortSignal` from container stdin (for /abort support)
  - Keep all IPC handling, stdin parsing, and stdout output logic intact

  **Preserve (DO NOT CHANGE):**
  - `ipc-mcp-stdio.ts` — untouched
  - Stdin JSON parsing logic
  - Stdout OUTPUT_START_MARKER / OUTPUT_END_MARKER protocol
  - `SECRET_ENV_VARS` list (move to shared location or keep in index.ts)
  - Error handling patterns

  **Must NOT do**:
  - Don't change the stdout output format (markers)
  - Don't change stdin input parsing
  - Don't touch `ipc-mcp-stdio.ts`
  - Don't add abstractions — direct SDK calls, no adapter pattern
  - Don't remove error handling — match current try/catch patterns
  - Don't implement streaming — use blocking `prompt()` only

  **Recommended Agent Profile**:
  - **Category**: `deep`
    - Reason: Largest task in the plan. Requires understanding both old and new SDK patterns, careful preservation of IO protocol, and creative solutions for behavioral differences.
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - None — deep code understanding needed, no specialized tools

  **Parallelization**:
  - **Can Run In Parallel**: NO (depends on Wave 1 outputs)
  - **Parallel Group**: Wave 2 (with Tasks 8, 9, 10 — but Task 7 is the critical path item)
  - **Blocks**: Tasks 11, 12, 14
  - **Blocked By**: Tasks 2, 3, 4, 5

  **References**:

  **Pattern References**:
  - `container/agent-runner/src/index.ts:1-588` — ENTIRE FILE is the edit target. Key sections:
    - Lines 1-18: Imports (to be replaced)
    - Lines 20-28: `SECRET_ENV_VARS` (to be preserved)
    - Lines 30-86: `MessageStream` class (to be removed)
    - Lines 88-170: `createPreCompactHook()` (to be removed — replaced by Task 5 plugin)
    - Lines 172-220: `createSanitizeBashHook()` (to be removed — replaced by Task 5 plugin)
    - Lines 222-395: Helper functions, types, utility code (review for SDK dependencies)
    - Lines 400-530: `runQuery()` function (PRIMARY REWRITE TARGET)
    - Lines 530-588: `main()` function (moderate changes)
  - `container/agent-runner/src/plugins/` — Plugin files from Task 5 (to be imported and wired)

  **API/Type References**:
  - OpenCode `createOpencode()`: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/sdk/js/src/v2/index.ts`
  - OpenCode `session.prompt()` return type: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/sdk/js/src/v2/gen/types.gen.ts` — `AssistantMessage`, `Part`, `TextPart`, `ToolPart`
  - OpenCode example: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/sdk/js/example/example.ts`
  - OpenCode Slack integration: `https://github.com/anomalyco/opencode/blob/bb8a1718/packages/slack/src/index.ts` — Real-world `session.prompt()` usage pattern

  **External References**:
  - Task 1 evidence (`task-1-assumption-results.md`) — Validated behavior for prompt(), config, etc.

  **WHY Each Reference Matters**:
  - Full index.ts: Must understand every section to know what to keep, remove, and rewrite
  - Plugin files: Must import and wire into OpenCode config correctly
  - OpenCode types: Must understand response shape to extract text output correctly
  - Slack integration: Shows real-world prompt→response→output pattern to follow
  - Task 1 evidence: Validated assumptions inform implementation choices

  **Acceptance Criteria**:
  - [ ] No imports from `@anthropic-ai/claude-agent-sdk`
  - [ ] `MessageStream` class removed
  - [ ] `createPreCompactHook` and `createSanitizeBashHook` removed (replaced by plugin imports)
  - [ ] `runQuery()` uses `createOpencode()` + `session.prompt()` pattern
  - [ ] Session ID persisted for conversation resume
  - [ ] OUTPUT_START_MARKER / OUTPUT_END_MARKER protocol preserved
  - [ ] Stdin JSON parsing preserved
  - [ ] `npx tsc --noEmit` passes
  - [ ] Error handling covers: prompt timeout, server spawn failure, session create failure

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: Agent-runner builds with no Claude SDK references
    Tool: Bash
    Preconditions: All Wave 1 tasks complete, source updated
    Steps:
      1. cd container/agent-runner && npx tsc --noEmit
      2. Assert exit code 0
      3. grep -r "claude-agent-sdk" container/agent-runner/src/
      4. Assert zero matches
      5. grep -r "MessageStream" container/agent-runner/src/index.ts
      6. Assert zero matches
      7. grep -n "OUTPUT_START_MARKER\|OUTPUT_END_MARKER" container/agent-runner/src/index.ts
      8. Assert both markers still present
    Expected Result: Clean compile, no Claude refs, output protocol preserved
    Failure Indicators: Type errors, remaining Claude imports, missing output markers
    Evidence: .sisyphus/evidence/task-7-agent-runner-build.txt

  Scenario: Agent-runner responds to simple prompt in container
    Tool: Bash
    Preconditions: Container built (Task 3), agent-runner rewritten
    Steps:
      1. ./container/build.sh
      2. echo '{"prompt":"Say hello","groupFolder":"test"}' | docker run --rm -i -e ANTHROPIC_API_KEY=$ANTHROPIC_API_KEY nanoclaw-agent
      3. Parse stdout for OUTPUT_START_MARKER...OUTPUT_END_MARKER
      4. Assert response text is non-empty between markers
    Expected Result: Agent processes prompt, returns response within output markers
    Failure Indicators: No output markers, empty response, timeout, crash
    Evidence: .sisyphus/evidence/task-7-agent-prompt.txt

  Scenario: Error handling works for invalid input
    Tool: Bash
    Preconditions: Container built
    Steps:
      1. echo '{"invalid":true}' | docker run --rm -i nanoclaw-agent 2>&1
      2. Assert process exits without crash (graceful error)
      3. Assert stderr contains error message (not stack trace)
    Expected Result: Graceful error handling, no unhandled exceptions
    Failure Indicators: Unhandled promise rejection, stack trace, container hang
    Evidence: .sisyphus/evidence/task-7-error-handling.txt
  ```

  **Commit**: YES
  - Message: `feat(container): migrate agent-runner to opencode sdk`
  - Files: `container/agent-runner/src/index.ts`
  - Pre-commit: `npx tsc --noEmit` in agent-runner + `./container/build.sh`

- [ ] 8. Migrate add-gmail Skill Overlay Files

  **What to do**:
  - Migrate `.claude/skills/add-gmail/modify/container/agent-runner/src/index.ts`:
    - This is a full copy of the main agent-runner index.ts with Gmail-specific additions
    - Apply the SAME changes as Task 7, but to this copy
    - Preserve any Gmail-specific additions (if any exist beyond the base)
  - Migrate `.claude/skills/add-gmail/modify/src/container-runner.ts`:
    - Apply the SAME config generation changes as Task 4, but to this copy
    - Replace `CLAUDE_CODE_*` env vars (lines 116-122 of the overlay)
    - Remove `/home/node/.claude` mount (line 140 of the overlay)
    - Update `readEnvFile` call (line 198 of the overlay)
  - Diff each overlay against the base file first to identify Gmail-specific additions that must be preserved

  **Must NOT do**:
  - Don't change Gmail-specific business logic
  - Don't change the skill overlay file structure/naming
  - Don't break the skill activation mechanism

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
    - Reason: Two files to migrate, but they're copies of files already migrated in Tasks 4+7. Main challenge is identifying and preserving Gmail-specific diffs.
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - `git-master`: Could help with diffing, but standard diff tools suffice

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 2 (with Tasks 7, 9, 10)
  - **Blocks**: Task 14
  - **Blocked By**: Tasks 2, 4 (need updated package.json pattern and config pattern)

  **References**:

  **Pattern References**:
  - `.claude/skills/add-gmail/modify/container/agent-runner/src/index.ts:1-593` — Full copy of agent-runner. Line 19: Claude SDK import. Compare with base `container/agent-runner/src/index.ts` to find Gmail-specific diffs.
  - `.claude/skills/add-gmail/modify/src/container-runner.ts:1-661` — Full copy of container-runner. Lines 116-122: `CLAUDE_CODE_*` env vars. Line 140: `.claude` mount. Line 198: `readEnvFile` with Claude tokens.
  - `container/agent-runner/src/index.ts` (post-Task 7) — The migrated version to use as reference/template
  - `src/container-runner.ts` (post-Task 4) — The migrated version to use as reference/template

  **WHY Each Reference Matters**:
  - Overlay files: Direct edit targets — must diff against base to find what's unique to Gmail overlay
  - Post-migration base files: Template for applying same changes to overlays

  **Acceptance Criteria**:
  - [ ] Both overlay files have no `@anthropic-ai/*` imports or references
  - [ ] Gmail-specific additions preserved (verify by diffing overlay vs base — diffs should only be Gmail-specific)
  - [ ] No `CLAUDE_CODE_*` env vars in container-runner overlay
  - [ ] No `.claude/settings.json` writes in container-runner overlay
  - [ ] `npx tsc --noEmit` passes (if applicable to overlay)

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: Gmail overlay files have no Claude references
    Tool: Bash
    Preconditions: Overlay files updated
    Steps:
      1. grep -r "claude-agent-sdk\|@anthropic-ai" .claude/skills/add-gmail/modify/
      2. Assert zero matches
      3. grep -r "CLAUDE_CODE_" .claude/skills/add-gmail/modify/src/container-runner.ts
      4. Assert zero matches
      5. grep -n "OPENCODE_CONFIG_CONTENT" .claude/skills/add-gmail/modify/src/container-runner.ts
      6. Assert at least one match
    Expected Result: No Claude refs, OpenCode config present
    Failure Indicators: Remaining Claude references, missing OpenCode config
    Evidence: .sisyphus/evidence/task-8-gmail-overlay.txt

  Scenario: Gmail-specific additions preserved
    Tool: Bash
    Preconditions: Both base and overlay files migrated
    Steps:
      1. diff container/agent-runner/src/index.ts .claude/skills/add-gmail/modify/container/agent-runner/src/index.ts
      2. Review diff output — diffs should only be Gmail-related additions
      3. Assert no "missing" base migration changes (both files have OpenCode SDK)
    Expected Result: Overlay has same OpenCode migration + Gmail additions
    Failure Indicators: Overlay missing migration changes, or Gmail additions removed
    Evidence: .sisyphus/evidence/task-8-gmail-diff.txt
  ```

  **Commit**: YES
  - Message: `feat(skills): migrate add-gmail and x-integration overlays`
  - Files: `.claude/skills/add-gmail/modify/container/agent-runner/src/index.ts`, `.claude/skills/add-gmail/modify/src/container-runner.ts`
  - Pre-commit: grep for stale references

- [ ] 9. Migrate x-integration Skill Overlay (agent.ts)

  **What to do**:
  - Migrate `.claude/skills/x-integration/agent.ts`:
    - Current: Uses `import { tool } from '@anthropic-ai/claude-agent-sdk'` to define MCP tools (x_post, x_like, x_reply, x_retweet, x_quote)
    - The `tool()` function from Claude SDK creates MCP tool definitions with name, description, input schema, and execute handler
    - Replace with standard MCP tool definition format compatible with OpenCode
    - Options:
      a. Convert to standard MCP server (using `@modelcontextprotocol/sdk`) — most portable
      b. Use OpenCode's native tool definition API if one exists
      c. Keep as MCP server configured via `config.mcp`
    - Recommend option (a): Standard MCP server, since OpenCode supports MCP natively
  - Preserve all 5 tool definitions and their execute handlers
  - Update `.claude/skills/x-integration/host.ts` if it references Claude SDK patterns

  **Must NOT do**:
  - Don't change the X/Twitter API integration logic (posting, liking, etc.)
  - Don't change tool names or descriptions (they're part of the agent's vocabulary)
  - Don't change the skill activation structure

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
    - Reason: Requires understanding Claude SDK's `tool()` function and translating to standard MCP tool format. Not trivial but well-scoped.
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - None — focused TypeScript refactoring

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 2 (with Tasks 7, 8, 10)
  - **Blocks**: Task 14
  - **Blocked By**: Task 2 (need OpenCode SDK available for type checking)

  **References**:

  **Pattern References**:
  - `.claude/skills/x-integration/agent.ts:1-243` — Full file. Line 12: `import { tool } from '@anthropic-ai/claude-agent-sdk'`. Lines 20-243: Five tool definitions (x_post, x_like, x_reply, x_retweet, x_quote) each with name, description, inputSchema, and execute handler.
  - `.claude/skills/x-integration/host.ts:1-50` — Host-side config. Line 26: references script paths.
  - `container/agent-runner/src/ipc-mcp-stdio.ts` — Example of a working MCP server in this codebase (for pattern reference on how MCP tools are defined without Claude SDK)

  **API/Type References**:
  - `@modelcontextprotocol/sdk` — Standard MCP SDK for defining tools (the portable approach)
  - Claude SDK `tool()` function signature — Need to understand input shape to convert

  **WHY Each Reference Matters**:
  - agent.ts: Direct edit target — need full understanding of all 5 tool definitions
  - ipc-mcp-stdio.ts: Shows how MCP tools are defined without Claude SDK in this codebase
  - MCP SDK: Target format for tool definitions

  **Acceptance Criteria**:
  - [ ] No `@anthropic-ai/*` imports in agent.ts
  - [ ] All 5 tools preserved: x_post, x_like, x_reply, x_retweet, x_quote
  - [ ] Tool names and descriptions unchanged
  - [ ] Tool execute handlers preserved (same X API logic)
  - [ ] File compiles with `npx tsc --noEmit`

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: X-integration tools migrated from Claude SDK
    Tool: Bash
    Preconditions: agent.ts updated
    Steps:
      1. grep "claude-agent-sdk" .claude/skills/x-integration/agent.ts
      2. Assert zero matches
      3. grep -c "x_post\|x_like\|x_reply\|x_retweet\|x_quote" .claude/skills/x-integration/agent.ts
      4. Assert count >= 5 (all tools present)
      5. grep -n "import" .claude/skills/x-integration/agent.ts | head -5
      6. Assert imports use MCP SDK or OpenCode SDK, not Claude SDK
    Expected Result: All tools present, no Claude SDK dependency
    Failure Indicators: Missing tools, Claude imports remain
    Evidence: .sisyphus/evidence/task-9-x-integration.txt
  ```

  **Commit**: YES (groups with Task 8)
  - Message: `feat(skills): migrate add-gmail and x-integration overlays`
  - Files: `.claude/skills/x-integration/agent.ts`
  - Pre-commit: grep for stale references

- [ ] 10. Update Setup/Verify Scripts + Tests

  **What to do**:
  - Update `setup/verify.ts`:
    - Line 102: Change `CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY` pattern to just `ANTHROPIC_API_KEY` (OpenCode uses the same key)
    - Remove any checks for `CLAUDE_CODE_*` env vars
    - Add check for `opencode` binary availability (if setup installs it host-side for verification)
  - Update `setup/environment.test.ts`:
    - Update test expectations to match new env var detection pattern
    - Remove tests for `CLAUDE_CODE_OAUTH_TOKEN`
  - Update `setup/register.ts`:
    - Lines 127-149: If it updates CLAUDE.md files with Claude-specific content, update to OpenCode-appropriate content
  - Update `setup/register.test.ts`:
    - Update test assertions to match new CLAUDE.md content
  - All changes should be minimal — only update what references Claude-specific env vars or SDK names

  **Must NOT do**:
  - Don't restructure the setup flow
  - Don't change the setup UX (interactive prompts, etc.)
  - Don't add new setup steps for OpenCode (save for a follow-up if needed)

  **Recommended Agent Profile**:
  - **Category**: `quick`
    - Reason: Small, focused changes to 4 files — mostly string replacements and test assertion updates
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - None — simple edits

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 2 (with Tasks 7, 8, 9)
  - **Blocks**: Task 14
  - **Blocked By**: Task 1 (need to know what env vars OpenCode actually uses)

  **References**:

  **Pattern References**:
  - `setup/verify.ts:102` — `CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY` pattern in env file check
  - `setup/environment.test.ts` — Tests for env var detection
  - `setup/register.ts:127-149` — CLAUDE.md content updates
  - `setup/register.test.ts` — Tests for CLAUDE.md content

  **WHY Each Reference Matters**:
  - Each file has specific Claude references that need updating to match the new SDK

  **Acceptance Criteria**:
  - [ ] No `CLAUDE_CODE_OAUTH_TOKEN` references in setup files
  - [ ] `bun test` passes for all setup tests
  - [ ] Environment check validates `ANTHROPIC_API_KEY` presence

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: Setup tests pass with updated assertions
    Tool: Bash
    Preconditions: Setup files updated
    Steps:
      1. cd setup && bun test
      2. Assert all tests pass
      3. grep -r "CLAUDE_CODE_OAUTH_TOKEN" setup/
      4. Assert zero matches
    Expected Result: All tests pass, no stale env var references
    Failure Indicators: Test failures, remaining Claude env var refs
    Evidence: .sisyphus/evidence/task-10-setup-tests.txt
  ```

  **Commit**: YES
  - Message: `test(setup): update verification scripts for opencode`
  - Files: `setup/verify.ts`, `setup/environment.test.ts`, `setup/register.ts`, `setup/register.test.ts`
  - Pre-commit: `bun test`

- [ ] 11. Wire /abort Command End-to-End

  **What to do**:
  - Connect the abort stub from Task 6 to actual container termination:
    - When `/abort` received and abort flag is set:
      1. Call `server.close()` on the OpenCode server instance (kills Go binary + agent)
      2. OR: Use Docker kill to terminate the container directly
      3. OR: Both — signal the agent process, then kill container if it doesn't stop
    - The container-runner needs to expose a way to abort a running container
  - In `container/agent-runner/src/index.ts`:
    - Pass `AbortSignal` to control the `session.prompt()` call
    - Listen for abort signal on stdin (e.g., special JSON message `{"abort": true}`)
    - When abort received: call `server.close()`, clean up, exit with known code
  - In `src/container-runner.ts`:
    - Accept `AbortSignal` from the orchestrator
    - When signal fires: write abort message to container stdin, then kill container after timeout
  - In `src/index.ts`:
    - When `/abort` command triggers: fire the AbortController for the group's active container
    - Send confirmation message: "Agent task aborted."
    - Clean up group state (reset active task flag)

  **Must NOT do**:
  - Don't leave orphan processes — ensure Go binary is killed when container stops
  - Don't corrupt conversation state — session should be resumable after abort
  - Don't change message format on the wire

  **Recommended Agent Profile**:
  - **Category**: `deep`
    - Reason: Cross-cutting concern spanning 3 files (host index.ts, container-runner.ts, agent-runner index.ts). Requires understanding process lifecycle and signal propagation.
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - None — process management, not specialized domain

  **Parallelization**:
  - **Can Run In Parallel**: NO (depends on Task 7's agent-runner rewrite)
  - **Parallel Group**: Wave 3 (with Tasks 12, 13, 14)
  - **Blocks**: Task 14
  - **Blocked By**: Tasks 6, 7

  **References**:

  **Pattern References**:
  - `src/index.ts` (post-Task 6) — Abort stub with AbortController
  - `container/agent-runner/src/index.ts` (post-Task 7) — Rewritten main with `session.prompt()` call to abort
  - `src/container-runner.ts` — Container spawn and lifecycle management. Need to understand how container handle/process is tracked.

  **API/Type References**:
  - OpenCode SDK `server.close()` — Kills the Go binary server process
  - `AbortController` / `AbortSignal` (Node.js built-in) — Standard abort mechanism
  - Docker CLI `docker kill` — Fallback container termination

  **WHY Each Reference Matters**:
  - All three files work together for abort: host receives command → container-runner sends signal → agent-runner stops prompt
  - server.close() is the clean shutdown path; docker kill is the fallback

  **Acceptance Criteria**:
  - [ ] `/abort` message cancels active agent prompt
  - [ ] Confirmation message sent back to user
  - [ ] Container process cleaned up (no orphans)
  - [ ] Session remains resumable after abort (next message works)
  - [ ] "No active task" response when no agent running
  - [ ] `npm run build` succeeds

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: Abort cancels active agent execution
    Tool: Bash
    Preconditions: Full system running (npm run dev), active agent prompt in progress
    Steps:
      1. Send a long-running prompt to agent (e.g., "Write a 1000 word essay")
      2. While agent is processing, send "/abort" message
      3. Assert agent execution stops within 5 seconds
      4. Assert confirmation message "Agent task aborted" received
      5. docker ps | grep nanoclaw
      6. Assert no orphan containers running
    Expected Result: Agent stops, confirmation sent, clean shutdown
    Failure Indicators: Agent continues, no confirmation, orphan container
    Evidence: .sisyphus/evidence/task-11-abort-active.txt

  Scenario: Abort with no active task returns message
    Tool: Bash
    Preconditions: System running, no active agent
    Steps:
      1. Send "/abort" message when no agent is running
      2. Assert response contains "No active task" or similar
    Expected Result: Informative response, no crash
    Failure Indicators: Crash, no response, cryptic error
    Evidence: .sisyphus/evidence/task-11-abort-inactive.txt

  Scenario: Session resumes after abort
    Tool: Bash
    Preconditions: Agent was aborted (Scenario 1 completed)
    Steps:
      1. Send a new message to the same group
      2. Assert agent responds normally
      3. Assert agent remembers context from before the abort
    Expected Result: Session continuity preserved post-abort
    Failure Indicators: Session lost, agent starts fresh, error on resume
    Evidence: .sisyphus/evidence/task-11-abort-resume.txt
  ```

  **Commit**: YES
  - Message: `feat(abort): implement /abort command for agent cancellation`
  - Files: `src/index.ts`, `src/container-runner.ts`, `container/agent-runner/src/index.ts`
  - Pre-commit: `npm run build`

- [ ] 12. Update Host-Side Env Var References + container-runner.ts Cleanup

  **What to do**:
  - In `src/container-runner.ts`:
    - Ensure all `CLAUDE_CODE_*` env var references are removed (may have remnants after Task 4)
    - Update `readSecrets()` / `readEnvFile()` calls to remove `CLAUDE_CODE_OAUTH_TOKEN`
    - Verify `OPENCODE_CONFIG_CONTENT` is being passed to container correctly
    - Remove `.claude/settings.json` writing logic if Task 4 left any
    - Remove `/home/node/.claude` mount if Task 4 left any
  - In `src/index.ts`:
    - Update any `CLAUDE_*` environment variable references to OpenCode equivalents
    - Remove `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` if referenced here
  - In `src/env.ts`:
    - If `readEnvFile()` has hardcoded `CLAUDE_*` env var names, update them
  - In `src/config.ts`:
    - If any config constants reference Claude-specific values, update them
  - Run `grep -r "CLAUDE_CODE\|claude_code\|claude-code" src/` to find and fix ALL remaining references

  **Must NOT do**:
  - Don't change host-side business logic
  - Don't add new dependencies
  - Don't restructure the env var management approach

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
    - Reason: Sweep across multiple host-side files for reference cleanup. Not hard but requires thoroughness.
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - `git-master`: Not needed — straightforward file edits

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 3 (with Tasks 11, 13, 14)
  - **Blocks**: Task 14
  - **Blocked By**: Tasks 4, 7 (need to see what's already been updated)

  **References**:

  **Pattern References**:
  - `src/container-runner.ts` (post-Task 4) — Check for remaining Claude references
  - `src/index.ts` (post-Task 6) — Check for remaining Claude references
  - `src/env.ts` — `readEnvFile()` utility (may have hardcoded env var names)
  - `src/config.ts` — Configuration constants

  **WHY Each Reference Matters**:
  - All host-side source files need sweep for stale Claude references after earlier tasks

  **Acceptance Criteria**:
  - [ ] `grep -r "CLAUDE_CODE" src/` returns zero matches (except comments)
  - [ ] `grep -r "claude-code" src/` returns zero matches
  - [ ] `npm run build` succeeds
  - [ ] `.env` file requirements documented (only `ANTHROPIC_API_KEY` needed)

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: No Claude references in host source
    Tool: Bash
    Preconditions: All host-side files updated
    Steps:
      1. grep -rn "CLAUDE_CODE" src/ | grep -v "//.*CLAUDE_CODE"
      2. Assert zero matches (excluding comments)
      3. grep -rn "claude-code" src/
      4. Assert zero matches
      5. grep -rn "@anthropic-ai/claude" src/
      6. Assert zero matches
      7. npm run build
      8. Assert exit code 0
    Expected Result: Clean host source, no stale refs, builds successfully
    Failure Indicators: Remaining Claude refs, build failure
    Evidence: .sisyphus/evidence/task-12-host-cleanup.txt
  ```

  **Commit**: YES
  - Message: `refactor(host): update env vars and config for opencode`
  - Files: `src/container-runner.ts`, `src/index.ts`, `src/env.ts`, `src/config.ts`
  - Pre-commit: `npm run build` + grep for stale refs

- [ ] 13. Update All Documentation Files

  **What to do**:
  - Update ALL 11 documentation files with accurate OpenCode references:
    - `README.md` — Replace Claude Code references with OpenCode, update architecture diagram, update Quick Start, update requirements
    - `README_zh.md` — Same changes, Chinese translation
    - `CLAUDE.md` (root) — Update key files table, development section, container build cache note
    - `groups/main/CLAUDE.md` — Update any Claude-specific instructions
    - `groups/global/CLAUDE.md` — Update any Claude-specific instructions
    - `docs/SPEC.md` — Update architecture spec to reflect OpenCode SDK
    - `docs/SDK_DEEP_DIVE.md` — Major rewrite — document OpenCode SDK patterns instead of Claude SDK
    - `docs/REQUIREMENTS.md` — Update SDK requirements and decisions
    - `docs/SECURITY.md` — Update security model description (container isolation unchanged, but SDK details change)
    - `docs/DEBUG_CHECKLIST.md` — Update debugging steps for OpenCode
    - `container/skills/agent-browser.md` — Update if it references Claude-specific tool names
  - Be accurate — don't just find-replace "Claude" with "OpenCode". Some references to "Claude" (the model) should stay; references to "Claude Code" (the SDK/CLI) should change.
  - Distinguish between:
    - "Claude" (the AI model by Anthropic) — KEEP
    - "Claude Code" / "Claude Agent SDK" (the tools) — REPLACE with "OpenCode" / "OpenCode SDK"
    - "CLAUDE.md" (the file name) — KEEP (it's a file in the project, the name stays unless explicitly renamed)

  **Must NOT do**:
  - Don't rename `CLAUDE.md` files (they're NanoClaw's memory files, the name is established)
  - Don't blindly find-replace "Claude" — the AI model name stays
  - Don't change the documentation structure or add new sections

  **Recommended Agent Profile**:
  - **Category**: `writing`
    - Reason: Documentation update task requiring careful prose editing across multiple files
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - None — writing-focused task

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 3 (with Tasks 11, 12, 14)
  - **Blocks**: Task 14
  - **Blocked By**: Task 1 (need to know accurate OpenCode details for docs)

  **References**:

  **Pattern References**:
  - All 11 doc files listed above — each needs review for Claude Code / Claude Agent SDK references
  - Post-migration source files — use as source of truth for accurate technical details

  **WHY Each Reference Matters**:
  - Each doc file may contain Claude-specific instructions that become inaccurate after migration

  **Acceptance Criteria**:
  - [ ] Zero references to "Claude Code" or "Claude Agent SDK" in docs ("Claude" the model can stay)
  - [ ] Zero references to `@anthropic-ai/claude-code` in docs
  - [ ] Architecture diagram updated to show OpenCode
  - [ ] All technical details accurate (env vars, config, commands)
  - [ ] README Quick Start section updated

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: Documentation has no stale SDK references
    Tool: Bash
    Preconditions: All doc files updated
    Steps:
      1. grep -rn "Claude Code" README.md docs/ CLAUDE.md groups/ container/skills/
      2. Assert zero matches (or only in historical/changelog context)
      3. grep -rn "claude-agent-sdk" README.md docs/ CLAUDE.md groups/ container/skills/
      4. Assert zero matches
      5. grep -rn "@anthropic-ai/claude-code" README.md docs/ CLAUDE.md groups/ container/skills/
      6. Assert zero matches
    Expected Result: No stale SDK references in any doc file
    Failure Indicators: Remaining stale references
    Evidence: .sisyphus/evidence/task-13-docs-cleanup.txt
  ```

  **Commit**: YES
  - Message: `docs: update all references from claude to opencode`
  - Files: All 11 doc files listed above
  - Pre-commit: grep for stale references

- [ ] 14. Integration Testing — Run AC1-AC8 Verification Suite

  **What to do**:
  - This is the comprehensive integration test task that verifies ALL acceptance criteria:
  - **AC1 — Basic agent execution:**
    - Build container: `./container/build.sh`
    - Run agent with simple prompt: `echo '{"prompt":"Say hello"}' | docker run ...`
    - Verify response between OUTPUT markers
  - **AC2 — IPC MCP tools:**
    - Run agent with IPC workspace mounted
    - Prompt agent to "Send a message saying test"
    - Verify IPC file created in `/workspace/ipc/`
    - Verify `send_message` tool was called via MCP
  - **AC3 — Session resumption:**
    - Run agent with prompt A, save session ID
    - Run agent with prompt B using same session ID
    - Verify agent references context from prompt A
  - **AC4 — PreCompact archiving:**
    - Trigger a long conversation that causes context compaction
    - Verify archive file created in `groups/{name}/transcripts/`
  - **AC5 — Bash sanitization:**
    - Prompt agent: "Run `env` and show me the output"
    - Verify ANTHROPIC_API_KEY not in the output
  - **AC6 — Container build:**
    - Already verified by `./container/build.sh` in AC1
    - Additionally verify image size < 2GB
  - **AC7 — Host integration (full flow):**
    - Start full system with `npm run dev`
    - Send WhatsApp message (or simulate via IPC)
    - Verify complete roundtrip: message → agent → response
  - **AC8 — Abort handling:**
    - Start long-running agent task
    - Send `/abort`
    - Verify cancellation and cleanup

  **Must NOT do**:
  - Don't skip any AC — all 8 must be verified
  - Don't modify source code to make tests pass — file bugs for follow-up if needed
  - Don't use mocks — this is integration testing against real OpenCode SDK

  **Recommended Agent Profile**:
  - **Category**: `deep`
    - Reason: Comprehensive integration testing requiring Docker, process management, IPC verification, and careful evidence collection across 8 acceptance criteria.
  - **Skills**: []
  - **Skills Evaluated but Omitted**:
    - `playwright`: No browser UI to test

  **Parallelization**:
  - **Can Run In Parallel**: NO (depends on all other tasks)
  - **Parallel Group**: Wave 3 (final implementation task before Final Verification)
  - **Blocks**: F1, F2, F3, F4
  - **Blocked By**: Tasks 7, 8, 9, 10, 11, 12, 13

  **References**:

  **Pattern References**:
  - All post-migration source files — use to understand actual behavior
  - `.sisyphus/evidence/task-*` — Evidence from earlier tasks to compare against

  **WHY Each Reference Matters**:
  - Integration testing exercises the full system — needs to understand all components

  **Acceptance Criteria**:
  - [ ] AC1: Agent responds to simple prompt ✔️
  - [ ] AC2: IPC MCP `send_message` works ✔️
  - [ ] AC3: Session resume works ✔️
  - [ ] AC4: PreCompact archive created ✔️
  - [ ] AC5: Bash secrets sanitized ✔️
  - [ ] AC6: Container builds, < 2GB ✔️
  - [ ] AC7: Full WhatsApp roundtrip works ✔️
  - [ ] AC8: /abort cancels and cleans up ✔️
  - [ ] All evidence files saved to `.sisyphus/evidence/task-14-*`

  **QA Scenarios (MANDATORY):**

  ```
  Scenario: AC1 - Basic agent execution
    Tool: Bash
    Preconditions: Container built, ANTHROPIC_API_KEY set
    Steps:
      1. ./container/build.sh
      2. echo '{"prompt":"What is 2+2?","groupFolder":"test"}' | docker run --rm -i -e ANTHROPIC_API_KEY=$ANTHROPIC_API_KEY nanoclaw-agent
      3. Parse stdout for OUTPUT_START_MARKER...OUTPUT_END_MARKER
      4. Assert response contains "4"
    Expected Result: Correct response within output markers
    Evidence: .sisyphus/evidence/task-14-ac1-basic.txt

  Scenario: AC3 - Session resume
    Tool: Bash
    Preconditions: AC1 passed
    Steps:
      1. Run agent with prompt "My name is TestBot. Remember this." — capture session ID from output
      2. Run agent with same session ID, prompt "What is my name?"
      3. Assert response references "TestBot"
    Expected Result: Agent remembers context across sessions
    Evidence: .sisyphus/evidence/task-14-ac3-resume.txt

  Scenario: AC5 - Bash secrets sanitized
    Tool: Bash
    Preconditions: Agent running in container
    Steps:
      1. Prompt agent: "Run the command: env | sort"
      2. Capture agent's response
      3. Assert response does NOT contain "ANTHROPIC_API_KEY=sk-"
      4. Assert response does NOT contain any SECRET_ENV_VARS values
    Expected Result: Secrets are not visible in bash environment
    Evidence: .sisyphus/evidence/task-14-ac5-secrets.txt

  Scenario: AC8 - Abort handling
    Tool: Bash
    Preconditions: Full system running
    Steps:
      1. Send long prompt to agent ("Write a detailed 5000 word essay about...")
      2. Wait 3 seconds for agent to start processing
      3. Send "/abort" command
      4. Assert abort confirmation within 10 seconds
      5. Assert no orphan docker containers (docker ps)
      6. Send follow-up message, assert agent responds normally
    Expected Result: Clean abort, confirmation, no orphans, session resilient
    Evidence: .sisyphus/evidence/task-14-ac8-abort.txt
  ```

  **Commit**: NO (testing only — evidence files don't need committing)

---

## Final Verification Wave (MANDATORY — after ALL implementation tasks)

> 4 review agents run in PARALLEL. ALL must APPROVE. Rejection → fix → re-run.

- [ ] F1. **Plan Compliance Audit** — `oracle`
      Read the plan end-to-end. For each "Must Have": verify implementation exists (read file, run command). For each "Must NOT Have": search codebase for forbidden patterns — reject with file:line if found. Check evidence files exist in `.sisyphus/evidence/`. Compare deliverables against plan. Verify zero references to `@anthropic-ai/claude-agent-sdk` or `@anthropic-ai/claude-code` remain in any source file.
      Output: `Must Have [N/N] | Must NOT Have [N/N] | Tasks [N/N] | VERDICT: APPROVE/REJECT`

- [ ] F2. **Code Quality Review** — `unspecified-high`
      Run `npx tsc --noEmit` in `container/agent-runner/` + `bun test` in `setup/`. Review all changed files for: `as any`/`@ts-ignore`, empty catches, `console.log` in prod code, commented-out Claude SDK code, unused imports. Check AI slop: excessive comments, over-abstraction, generic variable names. Verify no leftover `claude`/`anthropic` string literals in source files (docs excluded).
      Output: `Build [PASS/FAIL] | Tests [N pass/N fail] | Files [N clean/N issues] | VERDICT`

- [ ] F3. **Real Manual QA** — `unspecified-high`
      Start from clean state (`./container/build.sh`). Execute EVERY QA scenario from EVERY task — follow exact steps, capture evidence. Test cross-task integration: full message flow (WhatsApp → agent → IPC → WhatsApp). Test `/abort` during active agent execution. Test session resume after abort. Save to `.sisyphus/evidence/final-qa/`.
      Output: `Scenarios [N/N pass] | Integration [N/N] | Edge Cases [N tested] | VERDICT`

- [ ] F4. **Scope Fidelity Check** — `deep`
      For each task: read "What to do", read actual diff (`git diff`). Verify 1:1 — everything in spec was built, nothing beyond spec was built. Check "Must NOT do" compliance: IPC protocol unchanged, mount paths unchanged, stdout format unchanged, no host-side new dependencies. Detect cross-task contamination. Flag unaccounted changes.
      Output: `Tasks [N/N compliant] | Contamination [CLEAN/N issues] | Unaccounted [CLEAN/N files] | VERDICT`

---

## Commit Strategy

| Wave | Commit Message                                                 | Files                                                                                                | Pre-commit Check                   |
| ---- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------- |
| 0    | `chore(container): validate opencode sdk assumptions`          | `container/agent-runner/spike/` (temporary)                                                          | Manual verification of A1-A10      |
| 1    | `build(container): scaffold opencode sdk migration`            | `container/Dockerfile`, `container/agent-runner/package.json`, `container/agent-runner/src/plugins/` | `./container/build.sh`             |
| 2a   | `feat(container): migrate agent-runner to opencode sdk`        | `container/agent-runner/src/index.ts`                                                                | `npx tsc --noEmit` in agent-runner |
| 2b   | `feat(skills): migrate add-gmail and x-integration overlays`   | `.claude/skills/add-gmail/modify/`, `.claude/skills/x-integration/agent.ts`                          | `npx tsc --noEmit`                 |
| 2c   | `test(setup): update verification scripts for opencode`        | `setup/verify.ts`, `setup/environment.test.ts`, `setup/register.ts`, `setup/register.test.ts`        | `bun test`                         |
| 3a   | `feat(abort): implement /abort command for agent cancellation` | `src/index.ts`, `container/agent-runner/src/index.ts`                                                | `npm run build`                    |
| 3b   | `refactor(host): update env vars and config for opencode`      | `src/container-runner.ts`, `src/index.ts`                                                            | `npm run build`                    |
| 3c   | `docs: update all references from claude to opencode`          | All `.md` files                                                                                      | grep for stale references          |

---

## Success Criteria

### Verification Commands

```bash
./container/build.sh                     # Expected: exit 0, image built
docker run --rm nanoclaw-agent echo ok   # Expected: "ok"
npm run build                            # Expected: exit 0, no TS errors
bun test                                 # Expected: all tests pass
grep -r "claude-agent-sdk" container/    # Expected: no matches
grep -r "claude-agent-sdk" src/          # Expected: no matches
grep -r "@anthropic-ai/claude-code" container/Dockerfile  # Expected: no matches
```

### Final Checklist

- [ ] All "Must Have" features implemented and verified (AC1-AC8)
- [ ] All "Must NOT Have" guardrails respected
- [ ] Zero references to Claude SDK in source files
- [ ] All tests pass
- [ ] Container builds and runs successfully
- [ ] `/abort` command works end-to-end
- [ ] Skill overlay files migrated
- [ ] Documentation updated
