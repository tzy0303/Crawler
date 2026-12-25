import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';

test('網站密碼：加密 → 正確密碼解得開、錯誤密碼失敗；資料包打包/拆包', async () => {
  const { encryptBytes, decryptBytes, isEncrypted, packBundle, unpackBundle } = await import('../src/shared/crypto.js');
  const db = new TextEncoder().encode('SQLite format 3\0 假資料庫內容');
  const enc = await encryptBytes(packBundle({ sites: [{ id: 'a' }] }, db), '正確的長密碼 2026!');
  assert.ok(isEncrypted(enc));
  assert.ok(!new TextDecoder().decode(enc).includes('假資料庫'));
  const { json, db: back } = unpackBundle(await decryptBytes(enc, '正確的長密碼 2026!'));
  assert.deepEqual(json, { sites: [{ id: 'a' }] });
  assert.deepEqual([...back], [...db]);
  await assert.rejects(() => decryptBytes(enc, '錯的'), /密碼錯誤/);
});

test('網站資料包（CRW2）：網站固定鹽推導金鑰，同密碼同鹽可重複解密、錯密碼失敗', async () => {
  const C = await import('../src/shared/crypto.js');
  const data = new TextEncoder().encode('秘密資料');
  const k1 = await C.deriveSiteKey('長密碼#2026', 'crawler-site:me/repo');
  const enc = await C.encryptWithKey(data, k1);
  assert.ok(C.isSiteEncrypted(enc));
  // 重新推導（例如隔天網站更新後用記住的金鑰）也解得開
  const k2 = await C.deriveSiteKey('長密碼#2026', 'crawler-site:me/repo');
  assert.equal(new TextDecoder().decode(await C.decryptWithKey(enc, k2)), '秘密資料');
  await assert.rejects(async () => C.decryptWithKey(enc, await C.deriveSiteKey('錯的', 'crawler-site:me/repo')), /密碼錯誤/);
  await assert.rejects(async () => C.decryptWithKey(enc, await C.deriveSiteKey('長密碼#2026', 'crawler-site:other/repo')), /密碼錯誤/);
  // 金鑰不可匯出
  await assert.rejects(() => crypto.subtle.exportKey('raw', k1));
});

test('SSRF：內部網路位址一律擋下，公開位址放行', async () => {
  const { isPrivateAddress } = await import('../src/core/fetcher.js');
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '192.168.0.1', '169.254.169.254', '168.63.129.16', '100.64.1.1', '0.0.0.0', '::1', 'fe80::1', 'fd12::1', '::ffff:10.0.0.1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '203.74.205.1', '172.32.0.1', '2001:4860::8888']) assert.equal(isPrivateAddress(ip), false, ip);
});

test('網站密碼至少 12 個字', async () => {
  const { assertStrongPassword } = await import('../src/shared/crypto.js');
  assert.throws(() => assertStrongPassword('short-pw'), /至少要 12/);
  assert.throws(() => assertStrongPassword(undefined), /至少要 12/);
  assert.doesNotThrow(() => assertStrongPassword('a-long-enough-password'));
});

test('SSRF：IPv6 裡藏著內部 IPv4 的網址也要擋（Node 會把 [::ffff:127.0.0.1] 改寫成 [::ffff:7f00:1]）', async () => {
  const { assertPublicUrl, isPrivateAddress } = await import('../src/core/fetcher.js');
  for (const u of ['http://[::ffff:127.0.0.1]/', 'http://[::ffff:169.254.169.254]/latest/meta-data/', 'http://[64:ff9b::a9fe:a9fe]/',
    'http://[::ffff:10.0.0.1]/', 'http://[fec0::1]/', 'http://[::7f00:1]/']) {
    await assert.rejects(assertPublicUrl(new URL(u)), /內部網路/, u);
  }
  for (const ip of ['::ffff:7f00:1', '64:ff9b:1::5', 'fd12:3456::1', 'fe80::1%eth0', 'zz::1']) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['2001:4860:4860::8888', '::ffff:808:808', '64:ff9b::808:808', '2404:6800:4012::200e']) assert.equal(isPrivateAddress(ip), false, ip);
});

test('匯出資料夾保護：包含專案的資料夾、裝著別的東西的資料夾都不能拿來整個刪掉重建（只判斷，不刪）', async () => {
  const { unsafeOutputDir } = await import('../src/core/fsutil.js');
  const { mkdtempSync, mkdirSync: mk, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, dirname } = await import('node:path');
  const base = mkdtempSync(join(tmpdir(), 'outdir-'));
  try {
    const project = join(base, 'project');
    mk(join(project, 'src'), { recursive: true });
    writeFileSync(join(project, 'src', 'a.js'), '');
    assert.match(unsafeOutputDir(project, project), /專案/); // 就是專案本身
    assert.match(unsafeOutputDir(base, project), /專案/); // 專案的上層
    assert.match(unsafeOutputDir(dirname(base), project), /專案/);
    assert.match(unsafeOutputDir(join(project, 'src'), project), /別的東西/); // 專案裡有東西的資料夾
    assert.equal(unsafeOutputDir(join(project, '_site'), project), null); // 還不存在
    mk(join(project, '_old'));
    assert.equal(unsafeOutputDir(join(project, '_old'), project), null); // 空資料夾
    writeFileSync(join(project, '_old', 'static.json'), '{}');
    writeFileSync(join(project, '_old', 'index.html'), '');
    assert.equal(unsafeOutputDir(join(project, '_old'), project), null); // 之前匯出的
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
