/**
 * Step: verify — End-to-end health check of the full installation.
 * Replaces 09-verify.sh
 *
 * Uses better-sqlite3 directly (no sqlite3 CLI), platform-aware service checks.
 */
import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import Database from 'better-sqlite3';

import { STORE_DIR } from '../src/config.js';
import { logger } from '../src/logger.js';
import {
  getPlatform,
  getServiceManager,
  hasSystemd,
  isRoot,
} from './platform.js';
import { emitStatus } from './status.js';

export async function run(_args: string[]): Promise<void> {
  const projectRoot = process.cwd();
  const platform = getPlatform();
  const homeDir = os.homedir();

  logger.info('Starting verification');

  // 1. Check service status
  let service = 'not_found';
  const mgr = getServiceManager();

  if (mgr === 'launchd') {
    try {
      const output = execSync('launchctl list', { encoding: 'utf-8' });
      if (output.includes('com.nanoclaw')) {
        // Check if it has a PID (actually running)
        const line = output.split('\n').find((l) => l.includes('com.nanoclaw'));
        if (line) {
          const pidField = line.trim().split(/\s+/)[0];
          service = pidField !== '-' && pidField ? 'running' : 'stopped';
        }
      }
    } catch {
      // launchctl not available
    }
  } else if (mgr === 'systemd') {
    const prefix = isRoot() ? 'systemctl' : 'systemctl --user';
    try {
      execSync(`${prefix} is-active nanoclaw`, { stdio: 'ignore' });
      service = 'running';
    } catch {
      try {
        const output = execSync(`${prefix} list-unit-files`, {
          encoding: 'utf-8',
        });
        if (output.includes('nanoclaw')) {
          service = 'stopped';
        }
      } catch {
        // systemctl not available
      }
    }
  } else {
    // Check for nohup PID file
    const pidFile = path.join(projectRoot, 'nanoclaw.pid');
    if (fs.existsSync(pidFile)) {
      try {
        const pid = fs.readFileSync(pidFile, 'utf-8').trim();
        if (pid) {
          execSync(`kill -0 ${pid}`, { stdio: 'ignore' });
          service = 'running';
        }
      } catch {
        service = 'stopped';
      }
    }
  }
  logger.info({ service }, 'Service status');

  // 2. Check container runtime
  let containerRuntime = 'none';
  try {
    execSync('command -v container', { stdio: 'ignore' });
    containerRuntime = 'apple-container';
  } catch {
    try {
      execSync('docker info', { stdio: 'ignore' });
      containerRuntime = 'docker';
    } catch {
      // No runtime
    }
  }

  // Check opencode binary availability
  let opencodeAvailable = false;
  try {
    execSync('command -v opencode', { stdio: 'ignore' });
    opencodeAvailable = true;
  } catch {
    // opencode not available
  }

  // 3. Check credentials
  let credentials = 'missing';
  const envFile = path.join(projectRoot, '.env');
  if (fs.existsSync(envFile)) {
    const envContent = fs.readFileSync(envFile, 'utf-8');
    if (/^ANTHROPIC_API_KEY=/m.test(envContent)) {
      credentials = 'configured';
    }
  }

  // 4. Check WhatsApp auth
  let whatsappAuth = 'not_found';
  const authDir = path.join(projectRoot, 'store', 'auth');
  if (fs.existsSync(authDir) && fs.readdirSync(authDir).length > 0) {
    whatsappAuth = 'authenticated';
  }

  // 5. Check registered groups (using better-sqlite3, not sqlite3 CLI)
  let registeredGroups = 0;
  const dbPath = path.join(STORE_DIR, 'messages.db');
  if (fs.existsSync(dbPath)) {
    try {
      const db = new Database(dbPath, { readonly: true });
      const row = db
        .prepare('SELECT COUNT(*) as count FROM registered_groups')
        .get() as { count: number };
      registeredGroups = row.count;
      db.close();
    } catch {
      // Table might not exist
    }
  }

  // 6. Check mount allowlist
  let mountAllowlist = 'missing';
  if (
    fs.existsSync(
      path.join(homeDir, '.config', 'nanoclaw', 'mount-allowlist.json'),
    )
  ) {
    mountAllowlist = 'configured';
  }

  // Determine overall status
  const status =
    service === 'running' &&
    credentials !== 'missing' &&
    whatsappAuth !== 'not_found' &&
    registeredGroups > 0
      ? 'success'
      : 'failed';

  logger.info({ status }, 'Verification complete');

  emitStatus('VERIFY', {
    SERVICE: service,
    CONTAINER_RUNTIME: containerRuntime,
    OPENCODE_AVAILABLE: opencodeAvailable,
    CREDENTIALS: credentials,
    WHATSAPP_AUTH: whatsappAuth,
    REGISTERED_GROUPS: registeredGroups,
    MOUNT_ALLOWLIST: mountAllowlist,
    STATUS: status,
    LOG: 'logs/setup.log',
  });

  // If verification failed, attempt a rate-limited auto-repair run.
  if (status === 'failed') {
    try {
      const lastRepairFile = path.join(projectRoot, 'logs', 'last-repair');
      let shouldRepair = true;
      try {
        const content = fs.readFileSync(lastRepairFile, 'utf-8');
        const last = Number(content || '0');
        if (!isNaN(last) && Date.now() - last < 1000 * 60 * 60) {
          shouldRepair = false; // last repair within an hour
        }
      } catch {
        // no file, proceed
      }

      if (shouldRepair) {
        logger.info(
          'Verification failed — attempting rate-limited automated repair',
        );
        try {
          // Run the setup repair step (may emit its own status blocks)
          execSync('npx tsx setup/index.ts --step repair', {
            cwd: projectRoot,
            stdio: ['ignore', 'pipe', 'pipe'],
            encoding: 'utf-8',
            timeout: 10 * 60 * 1000,
          });
          fs.writeFileSync(lastRepairFile, String(Date.now()), 'utf-8');
        } catch (e: any) {
          logger.warn(
            { err: e?.message || String(e) },
            'Automated repair invocation failed',
          );
        }
      } else {
        logger.info(
          'Skipping automated repair — last repair attempt was within the hour',
        );
      }
    } catch (err) {
      logger.error({ err }, 'Failed while attempting automated repair');
    }

    process.exit(1);
  }
}
