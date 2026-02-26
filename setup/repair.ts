import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { emitStatus } from './status.js';

function runShell(
  cmd: string,
  cwd = process.cwd(),
): { ok: boolean; out: string } {
  try {
    const out = execSync(cmd, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
    });
    return { ok: true, out };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, out: msg };
  }
}

// Scan setup/build logs for common native module build failures (better-sqlite3)
export function detectBetterSqlite3Failure(logPaths: string[]): {
  found: boolean;
  snippet?: string;
  suggestions?: string[];
} {
  const patterns = [
    /better-sqlite3/iu,
    /node-gyp/iu,
    /sqlite3.h/iu,
    /libsqlite3/iu,
    /NODE_MODULE_VERSION/iu,
    /error: cannot find.*sqlite/iu,
  ];

  for (const lp of logPaths) {
    try {
      const txt = fs.readFileSync(lp, 'utf-8');
      for (const p of patterns) {
        const m = txt.match(p);
        if (m) {
          const snippet = txt
            .split('\n')
            .slice(0, 200)
            .join('\n')
            .slice(0, 4000);
          const suggestions: string[] = [];
          if (process.platform === 'linux') {
            suggestions.push(
              'Linux: Install build tools and sqlite headers: sudo apt-get update && sudo apt-get install -y build-essential python3 pkg-config libsqlite3-dev',
            );
            suggestions.push(
              'Then: rm -rf node_modules package-lock.json && npm cache clean --force && npm install',
            );
          } else if (process.platform === 'darwin') {
            suggestions.push(
              'macOS: Install Xcode Command Line Tools: xcode-select --install',
            );
            suggestions.push(
              'If using Homebrew SQLite (Apple Silicon): brew install pkg-config sqlite && export CPPFLAGS="-I/opt/homebrew/opt/sqlite/include" && export LDFLAGS="-L/opt/homebrew/opt/sqlite/lib"',
            );
            suggestions.push(
              'Then: npm rebuild better-sqlite3 --build-from-source --verbose',
            );
          } else {
            suggestions.push(
              'See better-sqlite3 docs: https://github.com/WiseLibs/better-sqlite3#installation',
            );
          }

          return { found: true, snippet, suggestions };
        }
      }
    } catch {
      // ignore inaccessible log files
    }
  }

  return { found: false };
}

export async function run(_args: string[]): Promise<void> {
  const projectRoot = process.cwd();
  fs.mkdirSync(path.join(projectRoot, 'logs'), { recursive: true });

  // Basic repair orchestration: check container runtime and restart service
  const containerCheck = runShell(
    "node -e \"try{require('child_process').execSync('docker info',{stdio:'ignore'});console.log('docker_ok')}catch(e){console.log('docker_missing')}\"",
  );

  const runtime =
    containerCheck.ok && containerCheck.out.includes('docker_ok')
      ? 'docker'
      : runShell('command -v container').ok
        ? 'apple-container'
        : 'none';

  // Detect stale docker group in systemd user session (works in shell but not from systemd)
  let dockerGroupStale = false;
  if (runtime === 'docker' && process.platform === 'linux') {
    const sr = runShell('systemd-run --user --pipe --wait docker info');
    if (!sr.ok) {
      const shellDocker = runShell('docker info');
      if (shellDocker.ok) dockerGroupStale = true;
    }
  }

  // Detect runtime reachability and prepare remedies
  let runtimeReachable = true;
  let runtimeRemedy = '';
  if (runtime === 'docker') {
    const info = runShell('docker info');
    if (!info.ok) {
      runtimeReachable = false;
      runtimeRemedy =
        process.platform === 'darwin'
          ? 'Docker not running: open Docker Desktop (open -a Docker) and wait; then re-run the repair step.'
          : 'Docker not running: sudo systemctl start docker && sudo systemctl status docker; then re-run the repair step.';
    }
  } else if (runtime === 'apple-container') {
    const info = runShell('container system status');
    if (!info.ok) {
      runtimeReachable = false;
      runtimeRemedy =
        'Apple Container not running: run `container system start` to start the runtime, then re-run the repair step.';
    }
  } else {
    runtimeReachable = false;
    runtimeRemedy =
      'No container runtime found (install Docker or Apple Container).';
  }

  // If runtime is not reachable, emit failure status with remediation and exit.
  if (!runtimeReachable) {
    emitStatus('REPAIR', {
      STATUS: 'failed',
      ERROR: 'container_runtime_unreachable',
      REMEDY: runtimeRemedy,
      LOG: 'logs/setup.log',
    });
    process.exit(1);
  }

  // If docker group is stale, offer an interactive immediate fix when running
  // in a terminal (non-CI). Support three modes:
  // 1) --apply-docker-acl passed to the repair step: run persistent ACL helper non-interactively
  // 2) TTY interactive prompt: ask and run the immediate setfacl one-off
  // 3) otherwise: emit remediation only
  let interactiveFixed = false;
  let persistentAclApplied = false;
  const args = Array.isArray(_args) ? _args : [];
  const aclScript = path.join(projectRoot, 'scripts', 'apply-docker-acl.sh');
  if (dockerGroupStale) {
    try {
      if (
        args.includes('--apply-docker-acl') ||
        process.env.AUTO_APPROVE_APPLY_DOCKER_ACL === '1'
      ) {
        // Non-interactive invocation of the persistent ACL helper.
        if (fs.existsSync(aclScript)) {
          runShell(`bash ${JSON.stringify(aclScript)}`);
          persistentAclApplied = true;
        }
      } else if (process.stdout.isTTY) {
        // Interactive immediate one-off fix via readline
        const rl = await import('node:readline');
        const reader = rl.createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        const answer = await new Promise<string>((res) => {
          reader.question(
            'Docker works in your shell but not in systemd. Run immediate fix (sudo setfacl -m u:$(whoami):rw /var/run/docker.sock)? [y/N] ',
            (a) => {
              reader.close();
              res((a || '').trim().toLowerCase());
            },
          );
        });
        if (answer === 'y' || answer === 'yes') {
          runShell(
            "/bin/sh -c 'sudo setfacl -m u:$(whoami):rw /var/run/docker.sock'",
          );
          interactiveFixed = true;
        }
      }
    } catch (e) {
      // ignore interactive failures; we will still emit remediation in status
      // but surface the error in logs if possible
      const _msg = e instanceof Error ? e.message : String(e);
      emitStatus('REPAIR', {
        STATUS: 'info',
        MSG: `interactive docker ACL helper failed: ${_msg}`,
      });
    }
  }

  const dockerRemedy = dockerGroupStale
    ? [
        'Immediate fix (one-off): sudo setfacl -m u:$(whoami):rw /var/run/docker.sock',
        'Persistent fix: run the following as root to add an ExecStartPost that reapplies ACLs after docker start:',
        "sudo mkdir -p /etc/systemd/system/docker.service.d && sudo tee /etc/systemd/system/docker.service.d/socket-acl.conf << 'EOF'",
        '[Service]',
        'ExecStartPost=/usr/bin/setfacl -m u:$(whoami):rw /var/run/docker.sock',
        'EOF',
        'Then: sudo systemctl daemon-reload',
      ].join(' || ')
    : '';

  emitStatus('REPAIR', {
    RUNTIME: runtime,
    STATUS: 'started',
    LOG: 'logs/setup.log',
    ...(dockerGroupStale
      ? { DOCKER_GROUP_STALE: true, DOCKER_GROUP_REMEDY: dockerRemedy }
      : {}),
    ...(interactiveFixed ? { INTERACTIVE_DOCKER_FIX: true } : {}),
    ...(persistentAclApplied ? { DOCKER_PERSISTENT_ACL_APPLIED: true } : {}),
  });

  // Attempt restart depending on platform.
  // Conservative: only non-destructive restart attempts and status emissions.
  try {
    if (process.platform === 'darwin') {
      // macOS: try launchctl kickstart
      runShell('launchctl kickstart -k gui/$(id -u)/com.nanoclaw');
    } else if (process.platform === 'linux') {
      // Prefer user systemd
      const userSystemd = runShell('systemctl --user is-active nanoclaw');
      if (userSystemd.ok) {
        runShell('systemctl --user daemon-reload');
        runShell('systemctl --user restart nanoclaw');
      } else {
        // fallback: run wrapper if exists
        const wrapper = path.join(projectRoot, 'start-nanoclaw.sh');
        if (fs.existsSync(wrapper)) {
          runShell(`bash ${JSON.stringify(wrapper)}`);
        }
      }
    }

    // After a successful restart attempt, check logs for native build failures
    const buildLog = path.join(projectRoot, 'logs', 'setup-build.log');
    const setupLog = path.join(projectRoot, 'logs', 'setup.log');
    const check = detectBetterSqlite3Failure([buildLog, setupLog]);

    if (check.found) {
      emitStatus('REPAIR', {
        STATUS: 'success',
        RUNTIME: runtime,
        LOG: 'logs/setup.log',
        NATIVE_MODULE_FAILURE: 'better-sqlite3',
        SUGGESTIONS: (check.suggestions || []).join(' || ') || '',
      });
    } else {
      emitStatus('REPAIR', {
        STATUS: 'success',
        RUNTIME: runtime,
        LOG: 'logs/setup.log',
      });
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    emitStatus('REPAIR', {
      STATUS: 'failed',
      ERROR: msg,
      LOG: 'logs/setup.log',
    });
    process.exit(1);
  }
}
