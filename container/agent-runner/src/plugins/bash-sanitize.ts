/**
 * BashSanitize Plugin
 *
 * Sanitizes Bash tool execution by unsetting secret environment variables.
 * Equivalent to createSanitizeBashHook() from legacy index.ts.
 *
 * OpenCode Equivalent:
 * - Uses `tool.execute.before` hook instead of `PreToolUse`
 * - Modifies output.args.command directly
 */

// Secrets to strip from Bash tool subprocess environments.
// These are needed by OpenCode for API auth but should never
// be visible to commands the agent runs.
const SECRET_ENV_VARS = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];

// Plugin type definition (inferred from OpenCode SDK documentation)
interface PluginContext {
  project: string;
  directory: string;
}

interface ToolExecuteInput {
  tool: string;
  args: {
    command?: string;
    [key: string]: unknown;
  };
}

interface ToolExecuteOutput {
  args: {
    command?: string;
    [key: string]: unknown;
  };
}

/**
 * BashSanitize Plugin
 *
 * Intercepts Bash tool execution and prepends environment sanitization commands.
 * This prevents secret API keys from being exposed to shell subprocesses.
 *
 * @example
 * Input command:  "echo $ANTHROPIC_API_KEY"
 * Output command: "unset ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN 2>/dev/null; echo $ANTHROPIC_API_KEY"
 */
export const BashSanitizePlugin = async (_ctx: PluginContext) => {
  return {
    'tool.execute.before': async (
      input: ToolExecuteInput,
      output: ToolExecuteOutput,
    ) => {
      // Only intercept Bash tool calls
      if (input.tool !== 'bash') {
        return;
      }

      // Get the command from input or output args
      const command = output.args.command || input.args.command;
      if (!command || typeof command !== 'string') {
        return;
      }

      // Prepend unset command to sanitize environment
      // 2>/dev/null suppresses errors if vars don't exist
      const unsetPrefix = `unset ${SECRET_ENV_VARS.join(' ')} 2>/dev/null; `;

      // Update the command in output args
      output.args.command = unsetPrefix + command;
    },
  };
};

// Re-export SECRET_ENV_VARS for use by other plugins
export { SECRET_ENV_VARS };

// Default export for compatibility
export default BashSanitizePlugin;
