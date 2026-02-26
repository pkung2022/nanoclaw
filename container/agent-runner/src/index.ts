/**
 * NanoClaw Agent Runner
 * Runs inside a container, receives config via stdin, outputs result to stdout
 *
 * Input protocol:
 *   Stdin: Full ContainerInput JSON (read until EOF, like before)
 *   IPC:   Follow-up messages written as JSON files to /workspace/ipc/input/
 *          Files: {type:"message", text:"..."}.json — polled and consumed
 *          Sentinel: /workspace/ipc/input/_close — signals session end
 *
 * Stdout protocol:
 *   Each result is wrapped in OUTPUT_START_MARKER / OUTPUT_END_MARKER pairs.
 *   Multiple results may be emitted (one per agent teams result).
 *   Final marker after loop ends signals completion.
 */

import fs from 'fs';
import path from 'path';
import { createOpencode } from '@opencode-ai/sdk';
import { fileURLToPath } from 'url';
import {
  PreCompactPlugin,
  BashSanitizePlugin,
  SECRET_ENV_VARS,
} from './plugins/index.js';

interface ContainerInput {
  prompt: string;
  sessionId?: string;
  groupFolder: string;
  chatJid: string;
  isMain: boolean;
  isScheduledTask?: boolean;
  assistantName?: string;
  secrets?: Record<string, string>;
}

interface ContainerOutput {
  status: 'success' | 'error';
  result: string | null;
  newSessionId?: string;
  error?: string;
}

const IPC_INPUT_DIR = '/workspace/ipc/input';
const IPC_INPUT_CLOSE_SENTINEL = path.join(IPC_INPUT_DIR, '_close');
const IPC_POLL_MS = 500;

async function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

const OUTPUT_START_MARKER = '---NANOCLAW_OUTPUT_START---';
const OUTPUT_END_MARKER = '---NANOCLAW_OUTPUT_END---';

function writeOutput(output: ContainerOutput): void {
  console.log(OUTPUT_START_MARKER);
  console.log(JSON.stringify(output));
  console.log(OUTPUT_END_MARKER);
}

function log(message: string): void {
  console.error(`[agent-runner] ${message}`);
}

/**
 * Check for _close sentinel.
 */
function shouldClose(): boolean {
  if (fs.existsSync(IPC_INPUT_CLOSE_SENTINEL)) {
    try {
      fs.unlinkSync(IPC_INPUT_CLOSE_SENTINEL);
    } catch {
      /* ignore */
    }
    return true;
  }
  return false;
}

/**
 * Drain all pending IPC input messages.
 * Returns messages found, or empty array.
 */
function drainIpcInput(): string[] {
  try {
    fs.mkdirSync(IPC_INPUT_DIR, { recursive: true });
    const files = fs
      .readdirSync(IPC_INPUT_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort();

    const messages: string[] = [];
    for (const file of files) {
      const filePath = path.join(IPC_INPUT_DIR, file);
      try {
        const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        fs.unlinkSync(filePath);
        if (data.type === 'message' && data.text) {
          messages.push(data.text);
        }
      } catch (err) {
        log(
          `Failed to process input file ${file}: ${err instanceof Error ? err.message : String(err)}`,
        );
        try {
          fs.unlinkSync(filePath);
        } catch {
          /* ignore */
        }
      }
    }
    return messages;
  } catch (err) {
    log(`IPC drain error: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/**
 * Wait for a new IPC message or _close sentinel.
 * Returns the messages as a single string, or null if _close.
 */
function waitForIpcMessage(): Promise<string | null> {
  return new Promise((resolve) => {
    const poll = () => {
      if (shouldClose()) {
        resolve(null);
        return;
      }
      const messages = drainIpcInput();
      if (messages.length > 0) {
        resolve(messages.join('\n'));
        return;
      }
      setTimeout(poll, IPC_POLL_MS);
    };
    poll();
  });
}

interface ServerRef {
  current: Awaited<ReturnType<typeof createOpencode>>['server'] | null;
}

/**
 * Run a single query and stream results via writeOutput.
 * Uses OpenCode SDK with blocking prompt() calls.
 * Polls IPC during prompt execution for follow-up messages.
 */
async function runQuery(
  prompt: string,
  sessionId: string | undefined,
  mcpServerPath: string,
  containerInput: ContainerInput,
  sdkEnv: Record<string, string | undefined>,
  abortSignal: AbortSignal,
  serverRef: ServerRef,
): Promise<{ newSessionId?: string; closedDuringQuery: boolean; aborted: boolean }> {
  // Build OpenCode config from environment
  const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}');

  // Add plugins to config (must be an array per SDK schema)
  if (!config.plugin) {
    config.plugin = [];
  }
  if (!config.plugin) {
    config.plugin = {};
  }

  // Create Opencode client and server
  let client: Awaited<ReturnType<typeof createOpencode>>['client'];
  let server: Awaited<ReturnType<typeof createOpencode>>['server'];

  try {
    const opencode = await createOpencode({ config });
    client = opencode.client;
    server = opencode.server;
    serverRef.current = server;
  } catch (err) {
    throw new Error(
      `Failed to create OpenCode client: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Create or resume session
  let currentSessionId: string;
  try {
    if (sessionId) {
      // Resume existing session
      currentSessionId = sessionId;
      log(`Resuming session: ${sessionId}`);
    } else {
      // Create new session
      const result = await client.session.create({
        body: {
          title: 'NanoClaw Session',
        },
      });
      // Check for error in result - use const to avoid type narrowing issues
      const resultError = (result as { error?: unknown }).error;
      if (resultError) {
        const errorStr = typeof resultError === 'object' ? JSON.stringify(resultError) : String(resultError);
        throw new Error(errorStr);
      }
      if (!result.data) {
        throw new Error('Failed to create session: no data returned');
      }
      currentSessionId = result.data.id;
      log(`Created new session: ${currentSessionId}`);
    }
  } catch (err) {
    const errorStr =
      err instanceof Error
        ? err.message
        : typeof err === 'object'
          ? JSON.stringify(err)
          : String(err);
    throw new Error(`Failed to create/resume session: ${errorStr}`);
  }

  // Load global CLAUDE.md as additional system context (shared across all groups)
  const globalClaudeMdPath = '/workspace/global/CLAUDE.md';
  let systemPrompt: string | undefined;
  if (!containerInput.isMain && fs.existsSync(globalClaudeMdPath)) {
    systemPrompt = fs.readFileSync(globalClaudeMdPath, 'utf-8');
  }

  // Poll IPC for follow-up messages during prompt execution
  let ipcPolling = true;
  let closedDuringQuery = false;
  let aborted = false;
  let pendingMessages: string[] = [];

  const pollIpcDuringQuery = () => {
    if (!ipcPolling) return;
    if (abortSignal.aborted) {
      log('Abort signal detected during query');
      aborted = true;
      ipcPolling = false;
      return;
    }
    if (shouldClose()) {
      log('Close sentinel detected during query');
      closedDuringQuery = true;
      ipcPolling = false;
      return;
    }
    const messages = drainIpcInput();
    for (const text of messages) {
      log(`Collected IPC message during query (${text.length} chars)`);
      pendingMessages.push(text);
    }
  };

  // Start IPC polling
  const pollInterval = setInterval(pollIpcDuringQuery, IPC_POLL_MS);
  pollIpcDuringQuery(); // Initial poll

  let resultText: string | null = null;

  try {
    // Build prompt parts - include pending IPC messages
    let fullPrompt = prompt;
    if (pendingMessages.length > 0) {
      fullPrompt += '\n' + pendingMessages.join('\n');
      pendingMessages = [];
    }

    // Check abort before executing
    if (abortSignal.aborted) {
      throw new Error('Query aborted');
    }

    // Execute prompt with OpenCode SDK
    const result = await client.session.prompt({
      path: { id: currentSessionId },
      query: { directory: '/workspace/group' },
      body: {
        parts: [{ type: 'text' as const, text: fullPrompt }],
        system: systemPrompt,
      },
    });

    if (result.error) {
      throw new Error(String(result.error) || 'Prompt failed');
    }

    // Extract response from result parts
    if (result.data?.parts && result.data.parts.length > 0) {
      const textParts: string[] = [];
      for (const part of result.data.parts) {
        if (part.type === 'text' && 'text' in part && part.text) {
          textParts.push(part.text);
        }
      }
      resultText = textParts.join('') || null;
    }

    log(`Query completed, result length: ${resultText?.length || 0} chars`);

    // Write output
    writeOutput({
      status: 'success',
      result: resultText,
      newSessionId: currentSessionId,
    });
  } catch (err) {
    if (abortSignal.aborted || aborted) {
      log('Query was aborted');
      throw new Error('Query aborted');
    }
    throw err;
  } finally {
    ipcPolling = false;
    clearInterval(pollInterval);
    // Close the server to terminate the Go binary
    if (serverRef.current) {
      log('Closing OpenCode server...');
      try {
        await server.close();
        log('OpenCode server closed');
      } catch (closeErr) {
        log(`Error closing server: ${closeErr instanceof Error ? closeErr.message : String(closeErr)}`);
      }
      serverRef.current = null;
    }
  }

  return { newSessionId: currentSessionId, closedDuringQuery, aborted };
}

async function main(): Promise<void> {
  let containerInput: ContainerInput;

  try {
    const stdinData = await readStdin();
    containerInput = JSON.parse(stdinData);
    // Delete the temp file the entrypoint wrote — it contains secrets
    try {
      fs.unlinkSync('/tmp/input.json');
    } catch {
      /* may not exist */
    }
    log(`Received input for group: ${containerInput.groupFolder}`);
  } catch (err) {
    writeOutput({
      status: 'error',
      result: null,
      error: `Failed to parse input: ${err instanceof Error ? err.message : String(err)}`,
    });
    process.exit(1);
  }

  // Build SDK env: merge secrets into process.env for the SDK only.
  // Secrets never touch process.env itself, so Bash subprocesses can't see them.
  const sdkEnv: Record<string, string | undefined> = { ...process.env };
  for (const [key, value] of Object.entries(containerInput.secrets || {})) {
    sdkEnv[key] = value;
  }

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const mcpServerPath = path.join(__dirname, 'ipc-mcp-stdio.js');

  let sessionId = containerInput.sessionId;
  fs.mkdirSync(IPC_INPUT_DIR, { recursive: true });

  // Clean up stale _close sentinel from previous container runs
  try {
    fs.unlinkSync(IPC_INPUT_CLOSE_SENTINEL);
  } catch {
    /* ignore */
  }

  // Build initial prompt (drain any pending IPC messages too)
  let prompt = containerInput.prompt;
  if (containerInput.isScheduledTask) {
    prompt = `[SCHEDULED TASK - The following message was sent automatically and is not coming directly from the user or group.]\n\n${prompt}`;
  }
  const pending = drainIpcInput();
  if (pending.length > 0) {
    log(`Draining ${pending.length} pending IPC messages into initial prompt`);
    prompt += '\n' + pending.join('\n');
  }

  // Create abort controller for handling /abort commands
  const abortController = new AbortController();
  let wasAborted = false;

  // Handle abort signal from container stdin (for /abort support)
  // Supports both JSON format {"abort": true} and legacy __ABORT__ string
  process.stdin.on('data', (chunk: Buffer) => {
    const text = chunk.toString().trim();
    // Check for JSON abort message
    try {
      const jsonData = JSON.parse(text);
      if (jsonData.abort === true) {
        log('Abort signal received (JSON format)');
        wasAborted = true;
        abortController.abort();
        return;
      }
    } catch {
      // Not JSON, check for legacy string format
    }
    // Legacy string format support
    if (text === '__ABORT__' || text === '/abort') {
      log('Abort signal received (legacy format)');
      wasAborted = true;
      abortController.abort();
    }
  });

  // Server reference to allow closing from abort handler
  const serverRef: ServerRef = { current: null };

  // Query loop: run query → wait for IPC message → run new query → repeat
  try {
    while (true) {
      log(`Starting query (session: ${sessionId || 'new'})...`);

      const queryResult = await runQuery(
        prompt,
        sessionId,
        mcpServerPath,
        containerInput,
        sdkEnv,
        abortController.signal,
        serverRef,
      );

      if (queryResult.newSessionId) {
        sessionId = queryResult.newSessionId;
      }

      // If _close was consumed during the query, exit immediately.
      // Don't emit a session-update marker (it would reset the host's
      // idle timer and cause a 30-min delay before the next _close).
      if (queryResult.closedDuringQuery) {
        log('Close sentinel consumed during query, exiting');
        break;
      }

      // If aborted, exit with special code
      if (queryResult.aborted) {
        log('Query was aborted, exiting gracefully');
        // Exit code 143 = 128 + 15 (SIGTERM-like)
        process.exit(143);
      }

      // Emit session update so host can track it
      writeOutput({ status: 'success', result: null, newSessionId: sessionId });

      log('Query ended, waiting for next IPC message...');

      // Wait for the next message or _close sentinel
      const nextMessage = await waitForIpcMessage();
      if (nextMessage === null) {
        log('Close sentinel received, exiting');
        break;
      }

      log(`Got new message (${nextMessage.length} chars), starting new query`);
      prompt = nextMessage;
    }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    log(`Agent error: ${errorMessage}`);
    
    // If this was an abort, exit gracefully with code 143
    if (wasAborted || errorMessage === 'Query aborted') {
      log('Exiting due to abort');
      // Exit code 143 = 128 + 15 (SIGTERM-like)
      process.exit(143);
    }
    
    writeOutput({
      status: 'error',
      result: null,
      newSessionId: sessionId,
      error: errorMessage,
    });
    process.exit(1);
  }
  
  // Normal exit
  process.exit(0);
}

main().catch((err) => {
  log(`Unhandled error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
