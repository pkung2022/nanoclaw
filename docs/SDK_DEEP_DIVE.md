# OpenCode SDK Deep Dive

Documentation for `@opencode-ai/sdk` usage in NanoClaw. OpenCode is an AI coding assistant SDK that runs Claude with tools and MCP servers.

## Overview

OpenCode provides a programmatic interface to run Claude with access to tools, file operations, and MCP servers. Unlike the previous Claude Agent SDK, OpenCode uses a configuration-based approach where settings are passed via the `OPENCODE_CONFIG_CONTENT` environment variable.

## Architecture

```
Host Process (Node.js)
  └── Spawns Container
        └── OpenCode Agent Runner
              └── @opencode-ai/sdk
                    └── Claude API calls, tool execution
                          └── MCP tools (nanoclaw scheduler, etc.)
```

The OpenCode SDK runs inside containers with:

- **Configuration via environment**: `OPENCODE_CONFIG_CONTENT` JSON
- **MCP server support**: Custom tools via Model Context Protocol
- **File system access**: Mounted directories only
- **Tool permissions**: Configurable allow/block lists

## Configuration

OpenCode uses a JSON configuration passed via the `OPENCODE_CONFIG_CONTENT` environment variable:

```typescript
interface OpenCodeConfig {
  yolo: boolean; // Auto-approve mode (non-interactive)
  mcp: {
    [serverName: string]: {
      type: 'local';
      command: string;
      args: string[];
      env: Record<string, string>;
    };
  };
  permission: {
    read: { [pattern: string]: 'allow' | 'block' };
    write: { [pattern: string]: 'allow' | 'block' };
    bash: { [pattern: string]: 'allow' | 'block' };
  };
  instructions: string[]; // Paths to AGENTS.md files
}
```

### NanoClaw Configuration

NanoClaw generates the OpenCode config dynamically per group:

```typescript
const config = {
  yolo: true, // Non-interactive mode for containers
  mcp: {
    nanoclaw: {
      type: 'local',
      command: 'node',
      args: ['/workspace/agent-runner/src/ipc-mcp-stdio.ts'],
      env: {
        NANOCLAW_CHAT_JID: chatJid,
        NANOCLAW_GROUP_FOLDER: groupFolder,
        NANOCLAW_IS_MAIN: String(isMain),
      },
    },
  },
  permission: {
    read: { '*': 'allow' },
    write: { '*': 'allow' },
    bash: { '*': 'allow' },
  },
  instructions: ['/workspace/global/AGENTS.md'],
};
```

## Agent Runner

The agent runner (`container/agent-runner/src/index.ts`) initializes OpenCode:

```typescript
import { createOpencode } from '@opencode-ai/sdk';

const opencode = await createOpencode({ config });
const client = opencode.client;
const server = opencode.server;
```

### Input/Output Protocol

The container uses JSON-based IPC via stdin/stdout:

**Input format** (sent via stdin):

```typescript
{
  prompt: string;
  sessionId?: string;
  groupFolder: string;
  chatJid: string;
  isMain: boolean;
  isScheduledTask?: boolean;
  assistantName?: string;
  secrets?: Record<string, string>;  // ANTHROPIC_API_KEY
}
```

**Output format** (sent via stdout with markers):

```
---NANOCLAW_OUTPUT_START---
{"status": "success", "result": "...", "newSessionId": "..."}
---NANOCLAW_OUTPUT_END---
```

## MCP Server Integration

NanoClaw provides a custom MCP server (`ipc-mcp-stdio.ts`) that exposes scheduling tools:

### Available Tools

| Tool            | Purpose                                   |
| --------------- | ----------------------------------------- |
| `schedule_task` | Schedule recurring or one-time tasks      |
| `list_tasks`    | Show tasks for the group (or all if main) |
| `get_task`      | Get task details and run history          |
| `update_task`   | Modify task prompt or schedule            |
| `pause_task`    | Pause a task                              |
| `resume_task`   | Resume a paused task                      |
| `cancel_task`   | Delete a task                             |
| `send_message`  | Send a WhatsApp message to the group      |

### Tool Schema Example

```typescript
{
  name: 'schedule_task',
  description: 'Schedule a task to run at a specific time or on a recurring schedule',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'The task prompt' },
      schedule_type: { type: 'string', enum: ['cron', 'interval', 'once'] },
      schedule_value: { type: 'string', description: 'Cron expression, interval in ms, or ISO timestamp' },
      target_group_jid: { type: 'string', description: 'Optional: target group JID (main only)' },
    },
    required: ['prompt', 'schedule_type', 'schedule_value'],
  },
}
```

## Authentication

OpenCode uses the `ANTHROPIC_API_KEY` environment variable for authentication with the Anthropic API.

```bash
# In .env file
ANTHROPIC_API_KEY=sk-ant-api03-...
```

The key is:

1. Read from `.env` by the host process
2. Passed to containers via the `secrets` field in stdin input
3. Used by OpenCode SDK to authenticate API calls

## Container Lifecycle

### Spawn

1. Host generates OpenCode config JSON
2. Host spawns container with `OPENCODE_CONFIG_CONTENT` env var
3. Container entrypoint starts the agent runner
4. Agent runner creates OpenCode client with the config

### Execution

1. Host sends input JSON via stdin
2. Agent runner processes the prompt through OpenCode
3. OpenCode calls Claude API with tools
4. Tools execute (Bash, file ops, MCP tools)
5. Results stream back via stdout markers

### Cleanup

1. Agent completes or times out
2. Container exits
3. Host parses final output from stdout
4. Session ID saved for continuity

## Differences from Claude Agent SDK

| Aspect      | Claude Agent SDK                                 | OpenCode SDK                          |
| ----------- | ------------------------------------------------ | ------------------------------------- |
| Package     | `@anthropic-ai/claude-agent-sdk`                 | `@opencode-ai/sdk`                    |
| Config      | `resume`, `cwd`, `mcpServers` options            | `OPENCODE_CONFIG_CONTENT` env var     |
| Auth        | `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` | `ANTHROPIC_API_KEY` only              |
| Mode        | `query()` function with async iterator           | `createOpencode()` with client/server |
| Session     | `resume` parameter for continuity                | Handled internally by OpenCode        |
| Permissions | `permissionMode` option                          | `permission` object in config         |

## Key Files

- `container/agent-runner/src/index.ts` - Agent runner entry point
- `container/agent-runner/src/ipc-mcp-stdio.ts` - MCP server for host communication
- `src/container-runner.ts` - Host-side container orchestration
- `src/env.ts` - Environment variable handling

## Plugins

The agent runner includes plugins for sanitizing output:

### Bash Sanitize Plugin

Removes sensitive environment variables from Bash tool output:

- `ANTHROPIC_API_KEY`
- `CLAUDE_CODE_OAUTH_TOKEN` (legacy)

### Pre-Compact Plugin

Handles conversation compaction, preserving critical information while reducing context size.

## Debugging

### Container Logs

Container logs include:

- OpenCode initialization
- Tool execution traces
- MCP server communication
- Error details

Location: `groups/{folder}/logs/container-{timestamp}.log`

### Verbose Mode

Set `LOG_LEVEL=debug` for detailed output:

```bash
LOG_LEVEL=debug npm run dev
```

### Manual Container Test

```bash
# Run a test container manually
echo '{"prompt": "Hello", "groupFolder": "main", "chatJid": "...", "isMain": true}' | \
  docker run -i --rm \
  -e OPENCODE_CONFIG_CONTENT='{"yolo": true, ...}' \
  nanoclaw-agent:latest
```

## References

- [OpenCode Documentation](https://opencode.ai/docs)
- [MCP Protocol](https://modelcontextprotocol.io/)
- [Anthropic API](https://docs.anthropic.com/)
