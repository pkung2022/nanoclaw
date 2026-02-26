import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { detectBetterSqlite3Failure } from './repair.js';

function makeTempFile(contents: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nanoclaw-test-'));
  const p = path.join(dir, 'log.txt');
  fs.writeFileSync(p, contents, 'utf-8');
  return p;
}

describe('detectBetterSqlite3Failure', () => {
  it('detects better-sqlite3 failure patterns and returns suggestions', () => {
    const content = `npm ERR! node-gyp
gyp ERR! configure error
error: sqlite3.h: No such file or directory
error: cannot find module better-sqlite3`;
    const p = makeTempFile(content);
    const res = detectBetterSqlite3Failure([p]);
    expect(res.found).toBe(true);
    expect(res.suggestions).toBeDefined();
    expect(res.suggestions?.length).toBeGreaterThan(0);
  });

  it('returns not found for clean logs', () => {
    const content = 'All good\nno errors here';
    const p = makeTempFile(content);
    const res = detectBetterSqlite3Failure([p]);
    expect(res.found).toBe(false);
  });
});
