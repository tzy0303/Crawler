import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';

test('日誌：只刪 12 個月以前的月日誌，其他檔案不動', async () => {
  const { pruneLogs } = await import('../src/config.js');
  const { mkdtempSync, readdirSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'logs-'));
  try {
    for (const f of ['2025-11.log', '2025-12.log', '2026-01.log', '2026-12.log', 'notes.txt', '2025-01.log.bak']) writeFileSync(join(dir, f), '');
    assert.deepEqual(pruneLogs(dir, '2026-12').sort(), ['2025-11.log', '2025-12.log']);
    assert.deepEqual(readdirSync(dir).sort(), ['2025-01.log.bak', '2026-01.log', '2026-12.log', 'notes.txt']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('台灣時間：和 toLocaleString(Asia/Taipei) 相同', async () => {
  const { taipeiTime, taipeiDate } = await import('../src/shared/time.js');
  for (const ms of [0, Date.UTC(2026, 11, 31, 16, 0, 0), Date.UTC(2026, 1, 28, 15, 59, 59), Date.now()]) {
    assert.equal(taipeiTime(ms), new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }));
  }
  assert.equal(taipeiDate(1, Date.UTC(2026, 0, 1, 0, 0, 0)), '2025-12-31'); // 台灣 1/1 08:00 的前一天
});
