---

## Task 12: Host-Side Env Var References Cleanup

### Date: 2026-02-26

### Summary

Host-side source files were already clean from previous migration tasks.
Only one minor change: updated comment in `src/container-runner.ts` to remove
outdated `.claude/` directory reference.

### Files Examined

| File | Status | Notes |
|------|--------|-------|
| `src/container-runner.ts` | Clean | OPENCODE_CONFIG_CONTENT passed correctly, no CLAUDE_CODE_* refs |
| `src/index.ts` | Clean | No Claude-specific env vars |
| `src/env.ts` | Clean | Generic readEnvFile() implementation |
| `src/config.ts` | Clean | No Claude-specific config constants |

### Environment Variables Required

**Required:**
- `ANTHROPIC_API_KEY` - API key for Anthropic/OpenCode

**Optional (configurable):**
- `ASSISTANT_NAME` - Assistant name (default: "Andy")
- `CONTAINER_IMAGE`, `CONTAINER_TIMEOUT`, `IDLE_TIMEOUT`, etc.

### Verification Commands

```bash
# All commands passed - no Claude references found
grep -rn "CLAUDE_CODE" src/ | grep -v "//.*CLAUDE_CODE"
grep -rn "claude-code" src/
grep -rn "@anthropic-ai/claude" src/
grep -rn "/home/node/.claude" src/

# Verify OpenCode config passing
grep -n "OPENCODE_CONFIG_CONTENT" src/container-runner.ts

# Build verification
npm run build
```

### Evidence

- `.sisyphus/evidence/task-12-host-cleanup.txt` - Full QA verification results


---

## Task 8: Gmail Skill Overlay Migration

### Date: 2026-02-26

### Migration Pattern: Skill Overlay Files

**Finding:** Skill overlays are full copies of base files with skill-specific additions. Migration requires:

1. Apply same base migration changes
2. Preserve skill-specific additions
3. Verify no Claude SDK references remain

#### Files Migrated

1. **`.claude/skills/add-gmail/modify/container/agent-runner/src/index.ts`**
   - Copied from migrated base (container/agent-runner/src/index.ts)
   - No Gmail-specific changes needed (MCP config moved to container-runner)

2. **`.claude/skills/add-gmail/modify/src/container-runner.ts`**
   - Applied same OpenCode config generation pattern as base
   - Preserved Gmail-specific additions:
     - `import os from 'os'`
     - `const homeDir = os.homedir()`
     - Gmail credentials mount (`~/.gmail-mcp` → `/home/node/.gmail-mcp`)
     - Gmail MCP server in `generateOpenCodeConfig()`
   - Removed:
     - `.claude/` directory creation
     - `settings.json` generation with CLAUDE*CODE*\* env vars
     - Skills sync to `.claude/skills/`
     - `/home/node/.claude` mount
     - `CLAUDE_CODE_OAUTH_TOKEN` from secrets

#### Gmail-Specific Additions Preserved

```typescript
// In buildVolumeMounts() - Gmail credentials mount
const gmailDir = path.join(homeDir, '.gmail-mcp');
if (fs.existsSync(gmailDir)) {
  mounts.push({
    hostPath: gmailDir,
    containerPath: '/home/node/.gmail-mcp',
    readonly: false, // MCP may need to refresh OAuth tokens
  });
}

// In generateOpenCodeConfig() - Gmail MCP server
gmail: {
  type: 'local' as const,
  command: 'npx',
  args: ['-y', '@gongrzhe/server-gmail-autoauth-mcp'],
},
```

#### Architecture Change: MCP Config Location

**Old Pattern:**

- Gmail MCP server configured in `agent-runner/src/index.ts`
- Used `query()` options.mcpServers

**New Pattern:**

- Gmail MCP server configured in `container-runner.ts`
- Added to `generateOpenCodeConfig()` mcp section
- Passed via `OPENCODE_CONFIG_CONTENT` env var
- Agent-runner reads config from environment

#### Verification Commands

```bash
# Check no Claude SDK references
grep -r "@anthropic-ai" .claude/skills/add-gmail/modify/
grep -r "claude-agent-sdk" .claude/skills/add-gmail/modify/

# Check no CLAUDE_CODE_ env vars
grep -r "CLAUDE_CODE_" .claude/skills/add-gmail/modify/src/container-runner.ts

# Verify OpenCode config present
grep -n "OPENCODE_CONFIG_CONTENT" .claude/skills/add-gmail/modify/src/container-runner.ts

# Verify Gmail additions preserved
grep -n "gmail-mcp" .claude/skills/add-gmail/modify/src/container-runner.ts
grep -n "@gongrzhe/server-gmail-autoauth-mcp" .claude/skills/add-gmail/modify/src/container-runner.ts
```

#### Key Insight: Agent-Runner Overlay = Base Copy

For Gmail skill, the agent-runner overlay doesn't need any changes because:

1. MCP servers are now configured in `container-runner.ts`
2. Agent-runner reads MCP config from `OPENCODE_CONFIG_CONTENT`
3. Gmail-specific behavior is entirely in container-runner

This simplifies skill overlay maintenance - agent-runner overlay can be an exact copy of the migrated base file.

### Evidence

- `.sisyphus/evidence/task-8-gmail-overlay.txt` - QA verification results
- `.sisyphus/evidence/task-8-gmail-diff.txt` - Diff showing Gmail-specific changes

---

## Task 7: Agent-Runner Rewrite Learnings

### Date: 2026-02-26

### OpenCode SDK Integration Patterns

#### 1. Client Initialization

```typescript
const { client, server } = await createOpencode({ config });
```

- Config passed via `OPENCODE_CONFIG_CONTENT` environment variable
- Returns both client (for API calls) and server (for cleanup)

#### 2. Session Management

```typescript
// Create new session
const result = await client.session.create({
  query: { directory: '/workspace/group' }
});
if (result.error || !result.data) {
  throw new Error('Failed to create session');
}
const sessionId = result.data.id;

// Resume existing session
const sessionId = existingSessionId;
```

- Session ID at `result.data.id`
- Directory passed in `query`, not top-level
- Must check `result.error` before accessing `result.data`

#### 3. Prompt Execution

```typescript
const result = await client.session.prompt({
  path: { id: sessionId },
  query: { directory: '/workspace/group' },
  body: {
    parts: [{ type: 'text' as const, text: prompt }],
    system: systemPrompt,
  }
});
```

- `path.id` contains session ID
- `query.directory` specifies working directory
- `body.parts` is array of TextPartInput
- `body.system` for system prompt

#### 4. Response Extraction

```typescript
if (result.data?.parts && result.data.parts.length > 0) {
  const textParts: string[] = [];
  for (const part of result.data.parts) {
    if (part.type === 'text' && 'text' in part && part.text) {
      textParts.push(part.text);
    }
  }
  const response = textParts.join('');
}
```

- Response in `result.data.parts`
- Parts is union type: TextPart | SubtaskPart | etc.
- Use type guards to safely extract text parts

#### 5. Error Handling

```typescript
if (result.error) {
  throw new Error(String(result.error));
}
```

- Error types don't have `.message` property
- `BadRequestError` has `data`, `errors`, `success`
- `NotFoundError` has `name`, `data.message`
- Convert to string for generic error handling

### TypeScript Challenges

1. **Part type narrowing**: Part is a union type, must use type guards
2. **Error type variance**: Different error types for different endpoints
3. **Options structure**: path/query/body nesting differs from SDK documentation

### Migration Differences from Claude Agent SDK

| Claude Agent SDK | OpenCode SDK |
|-----------------|--------------|
| `query({ prompt, options })` | `client.session.prompt({ path, query, body })` |
| Streaming with `for await` | Blocking `await` call |
| `resume: sessionId` option | Manual session ID tracking |
| `session_id` in message | `result.data.id` after create |
| `PreCompact` hook | Plugin `experimental.session.compacting` |
| `PreToolUse` hook | Plugin `tool.execute.before` |

### Session ID Persistence

- Store `sessionId` in main() loop
- Pass to runQuery() for resume
- Update after successful query
- Return in writeOutput for host tracking

### Plugin Integration

- Plugins imported from `./plugins/index.js`
- Plugins configured via config.plugin
- OPENCODE_PLUGIN_DIR env var for plugin loading
- Plugins handle: pre-compact, bash-sanitize



---

## Task 11: Abort Command Wiring Learnings

### Date: 2026-02-26

### Architecture Pattern: Host → Container Signal Propagation

When implementing abort/cancellation across container boundaries:

1. **Use standard patterns**: AbortController/AbortSignal is the idiomatic Node.js way
2. **Wire through all layers**: Orchestrator → Runner → Container → Agent
3. **Graceful then force**: Always try graceful shutdown first, then force kill

### Key Implementation Details

#### 1. AbortController Lifetime
- Created in `processGroupMessages()` before container starts
- Stored in `abortControllers[chatJid]` for lookup by `/abort` handler
- Cleaned up after `runAgent()` completes (success, error, or abort)

#### 2. Cross-Process Signaling
- Host writes JSON to container stdin: `{"abort": true}`
- Container parses stdin in data event handler
- Container's internal AbortController signals the running query

#### 3. Server Cleanup
- Must call `server.close()` to kill the OpenCode Go binary
- Do this in `finally` block to ensure cleanup even on errors
- Use a serverRef object to access server from outer scope

#### 4. Exit Codes
- Use distinctive exit codes for different scenarios
- Code 143 = 128 + 15 (SIGTERM-like) for abort
- Host can differentiate abort from crash by exit code

### Common Pitfalls Avoided

1. **Don't reuse AbortControllers**: Create new one for each container run
2. **Don't forget finally block**: Server cleanup must happen even on abort
3. **Check stdin state**: Verify `!container.stdin.destroyed` before writing
4. **Graceful timeout**: Give container time to cleanup before SIGKILL

### Testing Strategy

Unit testing this requires:
1. Mocking the OpenCode SDK
2. Simulating stdin/stdout streams
3. Verifying exit codes
4. Checking server.close() is called

Integration testing requires:
1. Running Docker container
2. Sending actual /abort command
3. Verifying no orphan processes
4. Checking session continuity

---

## Task 13: Update All Documentation Files

### Date: 2026-02-26

### Summary
Updated all 11 documentation files to replace Claude Code/Claude Agent SDK references with OpenCode/OpenCode SDK.

### Files Modified

| File | Changes |
|------|---------|
| README.md | Quick Start, architecture, philosophy, requirements |
| README_zh.md | Same changes, Chinese translation |
| CLAUDE.md (root) | Key files table, architecture description |
| groups/main/CLAUDE.md | No changes needed |
| groups/global/CLAUDE.md | No changes needed |
| docs/SPEC.md | Architecture spec, auth section, SDK references |
| docs/SDK_DEEP_DIVE.md | Complete rewrite for OpenCode SDK patterns |
| docs/REQUIREMENTS.md | SDK requirements, AI-native development |
| docs/SECURITY.md | Security model, credential handling |
| docs/DEBUG_CHECKLIST.md | Minimal changes needed |
| container/skills/agent-browser/SKILL.md | No changes needed |

### Distinction Rules Applied

**REPLACED (Claude Code/SDK tool references):**
- "Claude Code" -> "OpenCode"
- "Claude Agent SDK" -> "OpenCode SDK"
- `claude` command -> `opencode` command
- `@anthropic-ai/claude-agent-sdk` -> `@opencode-ai/sdk`
- `CLAUDE_CODE_OAUTH_TOKEN` -> removed (OpenCode uses ANTHROPIC_API_KEY only)

**KEPT (legitimate references):**
- "Claude" when referring to the AI model by Anthropic
- "CLAUDE.md" as the file name (established project convention)
- `@anthropic-ai/claude-agent-sdk` in SDK_DEEP_DIVE.md comparison table

### Key Documentation Updates

#### 1. README.md / README_zh.md
- Quick Start: `claude` -> `opencode`
- Architecture diagram: "Claude Agent SDK" -> "OpenCode SDK"
- Philosophy section: all "Claude Code" -> "OpenCode"
- Requirements: "Claude Code" -> "OpenCode"

#### 2. docs/SPEC.md
- Removed dual auth options (OAuth token no longer supported)
- Single auth method: ANTHROPIC_API_KEY
- Session management: OpenCode handles sessions internally
- Container config: OPENCODE_CONFIG_CONTENT env var

#### 3. docs/SDK_DEEP_DIVE.md (Complete Rewrite)
- Architecture: OpenCode agent runner flow
- Configuration: JSON via OPENCODE_CONFIG_CONTENT
- MCP integration: Custom nanoclaw MCP server
- Authentication: ANTHROPIC_API_KEY only
- Comparison table: Old SDK vs OpenCode SDK

#### 4. docs/SECURITY.md
- Credential filtering: ANTHROPIC_API_KEY only
- Session paths: .claude/ -> .opencode/ (where applicable)
- Container permissions: OpenCode permission config

### Verification Commands

```bash
# Check for stale references in target files
grep -rn "Claude Code" README.md README_zh.md CLAUDE.md \
  docs/SPEC.md docs/SDK_DEEP_DIVE.md docs/REQUIREMENTS.md \
  docs/SECURITY.md docs/DEBUG_CHECKLIST.md \
  groups/main/CLAUDE.md groups/global/CLAUDE.md \
  container/skills/agent-browser/SKILL.md

# Result: Only SDK_DEEP_DIVE.md comparison table (intentional)
```

### Evidence

- `.sisyphus/evidence/task-13-docs-cleanup.txt` - Full QA verification results

---

