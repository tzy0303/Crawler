import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { openDb } from '../src/core/store.js';
import { decryptBytes, encryptBytes } from '../src/shared/crypto.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PASSWORD = '測試用的長密碼 2026!';
const run = (dbFile, password, ...args) =>
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/fragment.js', ...args], {
    cwd: ROOT,
    env: { ...process.env, DB_FILE: dbFile, SITE_PASSWORD: password },
    encoding: 'utf8',
  });

function seed(file, count) {
  const db = openDb(file);
  try {
    db.prepare("INSERT INTO sites (id, name) VALUES ('beclass', 'BeClass')").run();
    const add = db.prepare(`INSERT INTO events (site_id, name, name_key, source_id, created_at, updated_at, last_seen_at)
      VALUES ('beclass', ?, ?, ?, '2026-12-30 06:00:00', '2026-12-30 06:00:00', '2026-12-30 06:00:00')`);
    for (let i = 0; i < count; i++) add.run(`活動 ${i}`, `活動${i}`, `id${i}`);
  } finally {
    db.close();
  }
}
const names = (file) => {
  const db = openDb(file);
  try {
    return db.prepare('SELECT name FROM events ORDER BY name').all().map((r) => r.name);
  } finally {
    db.close();
  }
};

test('fragment：先壓縮再加密，合併後資料相同；沒壓縮的舊片段也能合併；密碼錯誤會失敗', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fragment-test-'));
  try {
    const [home, enc, old] = ['home.db', 'new.enc', 'old.enc'].map((f) => join(dir, f));
    seed(home, 300);
    const exported = run(home, PASSWORD, 'export', 'beclass', enc);
    assert.equal(exported.status, 0, exported.stderr);

    const plain = await decryptBytes(new Uint8Array(readFileSync(enc)), PASSWORD);
    const raw = gunzipSync(plain);
    assert.equal(raw.subarray(0, 15).toString(), 'SQLite format 3');
    assert.ok(plain.length < raw.length / 2, '要真的有變小');
    writeFileSync(old, await encryptBytes(new Uint8Array(raw), PASSWORD));

    for (const [name, file] of [['a.db', enc], ['b.db', old]]) {
      const cloud = join(dir, name);
      const merged = run(cloud, PASSWORD, 'merge', file);
      assert.equal(merged.status, 0, merged.stderr);
      assert.deepEqual(names(cloud), names(home));
    }
    assert.notEqual(run(join(dir, 'c.db'), '另一個錯誤的長密碼 2026', 'merge', enc).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
