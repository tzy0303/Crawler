import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upsertEvent } from '../src/core/differ.js';
import { recomputeSiteFields } from '../src/core/fields.js';
import { openDb } from '../src/core/store.js';

test('依網站欄位排序：欄位名稱用參數傳入（名稱帶引號也正常），沒有值的排最後', async () => {
  const { queryEvents } = await import('../src/shared/query.js');
  const db = openDb(':memory:');
  const key = "講者's 等級";
  for (const [name, v] of [['甲', 3], ['乙', 1], ['丙', null], ['丁', 2]]) {
    upsertEvent(db, 's', { name, fields: v == null ? { 其他: 'x' } : { [key]: v, 其他: 'x' } });
  }
  upsertEvent(db, 's', { name: '戊', fields: { [key]: 5 } });
  recomputeSiteFields(db, 's');
  const names = (dir) => queryEvents(db, new URLSearchParams({ site: 's', sort: `f:${key}`, dir })).rows.map((r) => r.name);
  assert.deepEqual(names('asc'), ['乙', '丁', '甲', '戊', '丙']);
  assert.deepEqual(names('desc'), ['戊', '甲', '丁', '乙', '丙']);
});

test('「新」「改」標記：上上次成功之後的抓取都算，中途失敗那次新增的也要標', async () => {
  const { queryEvents, markRunIds } = await import('../src/shared/query.js');
  const { startRun, finishRun } = await import('../src/core/store.js');
  const db = openDb(':memory:');
  const stats = { pages: 1, seen: 1, newCount: 1, updatedCount: 0 };
  const run = (name, error, edit) => {
    const id = startRun(db, 's', 'test');
    upsertEvent(db, 's', { name, fields: { 地點: '台北' }, description: '原本' }, { runId: id });
    if (edit) upsertEvent(db, 's', { name: edit, fields: { 地點: '台北' }, description: `改 ${id}` }, { runId: id });
    finishRun(db, id, stats, error);
    return id;
  };
  const r1 = run('舊活動', null);
  const r2 = run('失敗那次新增', '詳細頁全部抓取失敗');
  const r3 = run('最近成功新增', null, '舊活動');
  const r4 = run('之後失敗新增', 'HTTP 403');
  const runs = Q_listRuns(db);
  // 由新到舊：r4 失敗、r3 成功、r2 失敗、r1 成功 → 上上次成功是 r1，之後的 r2～r4 都算
  assert.deepEqual(markRunIds(runs), [r4, r3, r2]);
  // 只有一次成功或全部失敗：列出來的都算
  assert.deepEqual(markRunIds(runs.filter((r) => r.id !== r1)), [r4, r3, r2]);
  assert.deepEqual(markRunIds([]), []);
  const names = (kind) => queryEvents(db, new URLSearchParams({ site: 's', run: [r4, r3, r2].join(','), kind })).rows.map((r) => r.name).sort();
  assert.deepEqual(names('new'), ['之後失敗新增', '失敗那次新增', '最近成功新增'].sort());
  assert.deepEqual(names('updated'), ['舊活動']);
  // 舊網址只帶一個 run 也照常
  assert.deepEqual(queryEvents(db, new URLSearchParams({ site: 's', run: String(r3), kind: 'new' })).rows.map((r) => r.name), ['最近成功新增']);
  // 亂填的 run 不會出錯，也不會列出全部
  assert.equal(queryEvents(db, new URLSearchParams({ site: 's', run: 'x,,', kind: 'new' })).total, 0);
  function Q_listRuns(d) { return d.prepare('SELECT * FROM crawl_runs WHERE site_id = ? ORDER BY id DESC').all('s'); }
});
