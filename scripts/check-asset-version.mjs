#!/usr/bin/env node
/**
 * 静态资源版本参数守卫（index.html -> app.js / styles.css，admin.html -> admin.js）
 *
 * 背景：这两个 HTML 用 ?v=<内容指纹> 引用静态资源。Cloudflare 对 /app.js、/admin.js
 * 这类 URL 下发 `cache-control: public, max-age=31536000, immutable`，URL 不变就一年不改缓存。
 * 一旦源码更新但 v 没同步，老访客与边缘节点会长期继续跑旧脚本，线上表现是「改了但没生效」。
 *
 * 规则：v 值必须等于对应文件 sha256 的前 8 位十六进制。
 * 用法：
 *   node scripts/check-asset-version.mjs          # 校验，不一致则退出码 1
 *   node scripts/check-asset-version.mjs --fix    # 直接把 HTML 里的 v 改成当前指纹
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const ENTRIES = [
  { html: 'public/index.html', url: '/app.js', file: 'public/app.js' },
  { html: 'public/index.html', url: '/styles.css', file: 'public/styles.css' },
  { html: 'public/admin.html', url: '/styles.css', file: 'public/styles.css' },
  { html: 'public/admin.html', url: '/admin.js', file: 'public/admin.js' },
];
const FIX = process.argv.includes('--fix');

// 指纹按「CRLF → LF 归一化后的字节」计算：否则 Windows 工作区（CRLF）与 CI（LF）算出的指纹不同，校验会互相打架
const sha8 = (p) => {
  const text = readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 8);
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const htmlCache = new Map();
const getHtml = (rel) => {
  if (!htmlCache.has(rel)) htmlCache.set(rel, readFileSync(path.join(ROOT, rel), 'utf8'));
  return htmlCache.get(rel);
};

let bad = 0;
let fixed = 0;

for (const a of ENTRIES) {
  const expected = sha8(a.file);
  const re = new RegExp(`${esc(a.url)}\\?v=([A-Za-z0-9]+)`);
  const html = getHtml(a.html);
  const m = html.match(re);
  if (!m) {
    // 引用存在但没带版本参数：一样会被 immutable 缓存钉住，--fix 时直接补齐
    const bare = new RegExp(`${esc(a.url)}(?=["'])`);
    if (!bare.test(html)) {
      console.error(`[x] ${a.html} 中找不到 ${a.url} 引用`);
      bad += 1;
      continue;
    }
    if (FIX) {
      htmlCache.set(a.html, html.replace(bare, `${a.url}?v=${expected}`));
      fixed += 1;
      console.log(`[fix] ${a.html} ${a.url} 缺少版本参数 -> ?v=${expected}`);
      continue;
    }
    console.error(`[x] ${a.html} ${a.url} 未带 ?v= 版本参数，改样式/脚本后老访客会继续吃缓存`);
    bad += 1;
    continue;
  }
  if (m[1] === expected) {
    console.log(`[ok] ${a.html} -> ${a.url}?v=${m[1]} 与 ${a.file} 内容一致`);
    continue;
  }
  if (FIX) {
    htmlCache.set(a.html, html.replace(re, `${a.url}?v=${expected}`));
    fixed += 1;
    console.log(`[fix] ${a.html} ${a.url} 版本参数 ${m[1]} -> ${expected}`);
  } else {
    console.error(`[x] ${a.html} ${a.url} 版本参数 ${m[1]} 已过期，${a.file} 当前指纹为 ${expected}`);
    bad += 1;
  }
}

if (FIX) {
  for (const [rel, text] of htmlCache) writeFileSync(path.join(ROOT, rel), text);
  if (fixed > 0) console.log(`已更新 ${fixed} 处版本参数`);
  if (bad > 0) {
    console.error('存在无法自动修复的引用（HTML 中缺少 ?v= 参数），请手工补齐后重试');
    process.exit(1);
  }
  console.log('静态资源版本参数校验通过');
  process.exit(0);
}

if (bad > 0) {
  console.error('\n静态资源内容已变更但版本参数没跟上：老访客会被 immutable 缓存钉在旧脚本上。');
  console.error('执行 `node scripts/check-asset-version.mjs --fix` 修复后随本次改动一起提交。');
  process.exit(1);
}
console.log('静态资源版本参数校验通过');
