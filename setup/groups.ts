/**
 * Step: groups — Connect to WhatsApp, fetch group metadata, write to DB.
 * Replaces 05-sync-groups.sh + 05b-list-groups.sh
 */
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import Database from 'better-sqlite3';

import { STORE_DIR } from '../src/config.js';
import { logger } from '../src/logger.js';
import { emitStatus } from './status.js';

function parseArgs(args: string[]): { list: boolean; limit: number } {
  let list = false;
  let limit = 30;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--list') list = true;
    if (args[i] === '--limit' && args[i + 1]) {
      limit = parseInt(args[i + 1], 10);
      i++;
    }
  }
  return { list, limit };
}

export async function run(args: string[]): Promise<void> {
  const projectRoot = process.cwd();
  const { list, limit } = parseArgs(args);

  if (list) {
    await listGroups(limit);
    return;
  }

  await syncGroups(projectRoot);
}

async function listGroups(limit: number): Promise<void> {
  const dbPath = path.join(STORE_DIR, 'messages.db');

  if (!fs.existsSync(dbPath)) {
    console.error('ERROR: database not found');
    process.exit(1);
  }

  const db = new Database(dbPath, { readonly: true });
  const rows = db
    .prepare(
      `SELECT jid, name FROM chats
     WHERE jid LIKE '%@g.us' AND jid <> '__group_sync__' AND name <> jid
     ORDER BY last_message_time DESC
     LIMIT ?`,
    )
    .all(limit) as Array<{ jid: string; name: string }>;
  db.close();

  for (const row of rows) {
    console.log(`${row.jid}|${row.name}`);
  }
}

async function syncGroups(projectRoot: string): Promise<void> {
  // Build TypeScript first
  logger.info('Building TypeScript');
  let buildOk = false;
  try {
    execSync('npm run build', {
      cwd: projectRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    buildOk = true;
    logger.info('Build succeeded');
  } catch {
    logger.error('Build failed');
    emitStatus('SYNC_GROUPS', {
      BUILD: 'failed',
      SYNC: 'skipped',
      GROUPS_IN_DB: 0,
      STATUS: 'failed',
      ERROR: 'build_failed',
      LOG: 'logs/setup.log',
    });
    process.exit(1);
  }

  // Run in-process group sync (avoid node -e quoting issues and child-process binding differences)
  logger.info('Fetching group metadata');
  let syncOk = false;
  try {
    // Dynamic imports to avoid loading these dependencies unless this step runs
    const baileys = await import('@whiskeysockets/baileys');
    const pino = (await import('pino')).default;

    const authDir = path.join('store', 'auth');
    const dbPathLocal = path.join(STORE_DIR, 'messages.db');

    if (!fs.existsSync(authDir)) {
      logger.error('NO_AUTH');
      throw new Error('NO_AUTH');
    }

    const localDb = new Database(dbPathLocal);
    localDb.pragma('journal_mode = WAL');
    localDb.exec(
      'CREATE TABLE IF NOT EXISTS chats (jid TEXT PRIMARY KEY, name TEXT, last_message_time TEXT)',
    );

    const upsertLocal = localDb.prepare(
      'INSERT INTO chats (jid, name, last_message_time) VALUES (?, ?, ?) ON CONFLICT(jid) DO UPDATE SET name = excluded.name',
    );

    const logger2 = pino({ level: 'silent' });
    const { state, saveCreds } = await baileys.useMultiFileAuthState(authDir);

    const sock = baileys.default({
      auth: {
        creds: state.creds,
        keys: baileys.makeCacheableSignalKeyStore(state.keys, logger2),
      },
      printQRInTerminal: false,
      logger: logger2,
      browser: baileys.Browsers.macOS('Chrome'),
    });

    const timeout = setTimeout(() => {
      logger.error('TIMEOUT');
      try {
        sock.end();
      } catch {}
      try {
        localDb.close();
      } catch {}
    }, 30000);

    sock.ev.on('creds.update', saveCreds);

    await new Promise<void>((resolve, reject) => {
      sock.ev.on('connection.update', async (update) => {
        if (update.connection === 'open') {
          try {
            const groups = await sock.groupFetchAllParticipating();
            const now = new Date().toISOString();
            let count = 0;
            for (const [jid, metadata] of Object.entries(groups)) {
              // @ts-ignore runtime metadata shape
              if ((metadata as any).subject) {
                upsertLocal.run(jid, (metadata as any).subject, now);
                count++;
              }
            }
            logger.info({ synced: count }, 'Groups synced');
            syncOk = true;
          } catch (err: any) {
            logger.error({ err }, 'FETCH_ERROR');
          } finally {
            clearTimeout(timeout);
            try {
              sock.end();
            } catch {}
            try {
              localDb.close();
            } catch {}
            resolve();
          }
        } else if (update.connection === 'close') {
          clearTimeout(timeout);
          logger.error('CONNECTION_CLOSED');
          try {
            localDb.close();
          } catch {}
          reject(new Error('CONNECTION_CLOSED'));
        }
      });
    });
  } catch (err) {
    logger.error({ err }, 'Sync failed');
  }

  // Count groups in DB using better-sqlite3 (no sqlite3 CLI)
  let groupsInDb = 0;
  const dbPath = path.join(STORE_DIR, 'messages.db');
  if (fs.existsSync(dbPath)) {
    try {
      const db = new Database(dbPath, { readonly: true });
      const row = db
        .prepare(
          "SELECT COUNT(*) as count FROM chats WHERE jid LIKE '%@g.us' AND jid <> '__group_sync__'",
        )
        .get() as { count: number };
      groupsInDb = row.count;
      db.close();
    } catch {
      // DB may not exist yet
    }
  }

  const status = syncOk ? 'success' : 'failed';

  emitStatus('SYNC_GROUPS', {
    BUILD: buildOk ? 'success' : 'failed',
    SYNC: syncOk ? 'success' : 'failed',
    GROUPS_IN_DB: groupsInDb,
    STATUS: status,
    LOG: 'logs/setup.log',
  });

  if (status === 'failed') process.exit(1);
}
