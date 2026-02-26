/**
 * NanoClaw OpenCode Plugins
 *
 * Plugin barrel export - aggregates all plugins for the agent runner.
 *
 * Plugins:
 * - PreCompactPlugin: Archives conversation before session compaction
 * - BashSanitizePlugin: Sanitizes Bash tool environment
 */

export { PreCompactPlugin } from './pre-compact.js';
export { BashSanitizePlugin, SECRET_ENV_VARS } from './bash-sanitize.js';
