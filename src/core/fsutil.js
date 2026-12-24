import { copyFileSync, existsSync, mkdirSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * 要「整個刪掉重建」的輸出資料夾安不安全：只判斷，不刪任何東西。
 * 不安全的情況：資料夾包含整個專案（例如打成 . 或專案的上層），或裡面已經有別的東西、不是之前匯出的（沒有 marker 檔）。
 * @returns 不安全的原因；安全時回傳 null
 */
export function unsafeOutputDir(out, projectRoot, marker = 'static.json') {
  const rel = relative(resolve(out), resolve(projectRoot));
  if (!rel.startsWith('..') && !/^[a-z]:/i.test(rel)) return '這個資料夾包含整個專案';
  if (existsSync(out) && readdirSync(out).length > 0 && !existsSync(join(out, marker))) return '資料夾裡已經有別的東西（不是之前匯出的網頁）';
  return null;
}

// Node 25 的 fs.rmSync / cpSync 在 Windows 中文路徑會整個程序崩潰，自己遞迴處理
export function removeDir(dir) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) removeDir(p);
    else unlinkSync(p);
  }
  rmdirSync(dir);
}

export function copyDir(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    if (e.isDirectory()) copyDir(join(src, e.name), join(dst, e.name));
    else copyFileSync(join(src, e.name), join(dst, e.name));
  }
}
