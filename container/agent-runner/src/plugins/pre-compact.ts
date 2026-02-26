/**
 * PreCompact Plugin
 *
 * Archives conversation history before session compaction.
 * Equivalent to createPreCompactHook() from legacy index.ts.
 *
 * OpenCode Difference:
 * - Claude Agent SDK used JSONL transcript files
 * - OpenCode stores conversation in SQLite
 * - We extract conversation from the session via the client before compaction
 */

import * as fs from 'fs';
import * as path from 'path';

// Plugin type definition (inferred from OpenCode SDK documentation)
interface PluginContext {
  project: string;
  client: {
    session: {
      messages: {
        list: (params: { path: { id: string } }) => Promise<{
          data?: Array<{
            id: string;
            role: 'user' | 'assistant';
            parts?: Array<{
              type: string;
              text?: string;
            }>;
          }>;
        }>;
      };
    };
  };
  directory: string;
}

interface CompactingInput {
  session: {
    id: string;
    title?: string;
    directory: string;
  };
  messages: Array<{
    id: string;
    role: 'user' | 'assistant';
    content?: string;
    parts?: Array<{
      type: string;
      text?: string;
    }>;
  }>;
}

interface CompactingOutput {
  context: string[];
  prompt?: string;
}

interface ParsedMessage {
  role: 'user' | 'assistant';
  content: string;
}

// Secrets to strip - must match bash-sanitize.ts
const SECRET_ENV_VARS = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];

/**
 * Sanitize a string by removing secret values
 */
function sanitizeSecrets(text: string): string {
  let sanitized = text;
  for (const secretVar of SECRET_ENV_VARS) {
    const value = process.env[secretVar];
    if (value) {
      sanitized = sanitized.split(value).join(`[${secretVar}]`);
    }
  }
  return sanitized;
}

/**
 * Generate a filename-safe version of the session title
 */
function sanitizeFilename(summary: string): string {
  return summary
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
}

/**
 * Generate a fallback name if no summary is available
 */
function generateFallbackName(): string {
  const time = new Date();
  return `conversation-${time.getHours().toString().padStart(2, '0')}${time.getMinutes().toString().padStart(2, '0')}`;
}

/**
 * Format a date/time for the archive header
 */
function formatDateTime(d: Date): string {
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

/**
 * Format messages as markdown for archiving
 */
function formatTranscriptMarkdown(
  messages: ParsedMessage[],
  title?: string | null,
  assistantName?: string,
): string {
  const now = new Date();
  const lines: string[] = [];

  lines.push(`# ${title || 'Conversation'}`);
  lines.push('');
  lines.push(`Archived: ${formatDateTime(now)}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const msg of messages) {
    const sender = msg.role === 'user' ? 'User' : assistantName || 'Assistant';
    // Truncate very long messages
    const content =
      msg.content.length > 2000
        ? msg.content.slice(0, 2000) + '...'
        : msg.content;
    lines.push(`**${sender}**: ${content}`);
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Extract text content from message parts
 */
function extractContentFromParts(
  parts?: Array<{ type: string; text?: string }>,
): string {
  if (!parts) return '';
  return parts
    .filter((p) => p.type === 'text' && p.text)
    .map((p) => p.text!)
    .join('');
}

/**
 * PreCompact Plugin
 *
 * Archives conversation to /workspace/group/conversations/ before compaction.
 * Preserves the same archive format as the legacy implementation.
 */
export const PreCompactPlugin = async (ctx: PluginContext) => {
  return {
    'experimental.session.compacting': async (
      input: CompactingInput,
      _output: CompactingOutput,
    ) => {
      try {
        const sessionId = input.session.id;
        const title = input.session.title;

        // Extract messages from input (provided by OpenCode)
        const rawMessages = input.messages || [];

        if (rawMessages.length === 0) {
          console.error('[pre-compact] No messages to archive');
          return;
        }

        // Parse messages into the format we need
        const messages: ParsedMessage[] = [];
        for (const msg of rawMessages) {
          const content = msg.content || extractContentFromParts(msg.parts);
          if (content) {
            messages.push({
              role: msg.role,
              content: sanitizeSecrets(content),
            });
          }
        }

        if (messages.length === 0) {
          console.error('[pre-compact] No valid messages to archive');
          return;
        }

        // Generate filename
        const name = title ? sanitizeFilename(title) : generateFallbackName();
        const date = new Date().toISOString().split('T')[0];
        const filename = `${date}-${name}.md`;

        // Determine archive directory
        // Use /workspace/group/conversations/ to match legacy behavior
        const conversationsDir = '/workspace/group/conversations';
        fs.mkdirSync(conversationsDir, { recursive: true });

        const filePath = path.join(conversationsDir, filename);

        // Format and write markdown
        const markdown = formatTranscriptMarkdown(messages, title);
        fs.writeFileSync(filePath, markdown);

        console.error(`[pre-compact] Archived conversation to ${filePath}`);
      } catch (err) {
        console.error(
          `[pre-compact] Failed to archive: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  };
};

// Default export for compatibility
export default PreCompactPlugin;
