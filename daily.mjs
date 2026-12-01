#!/usr/bin/env node
/**
 * tvbox-src · 多源聚合 + csp 源站测速 + Top 66 输出
 *
 * 零第三方依赖，只使用 Node >= 18 内置能力。
 * 本文件既是 CLI（直接 node daily.mjs），也是模块（测试里 import 纯函数）。
 */

import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const VERSION = '1.0.0';

/** 运行时配置默认值。字段含义见 spec §5.4 */
export const DEFAULTS = {
  output: { topN: 66, maxTtfbMs: 8000, keepRuns: 30 },
  probe: { concurrency: 16, timeoutMs: 8000, budgetMs: 360000 },
  publish: {
    local: { enabled: true, dir: '/www/wwwroot/tvbox' },
    sftp: {
      enabled: false,
      host: '',
      port: 3535,
      user: '',
      auth: 'key',
      keyPath: '/opt/tvbox/id_ed25519',
      password: '',
      remoteDir: '/tvbox',
    },
  },
  schedule: { onCalendar: '*-*-* 06:00:00' },
};

/**
 * 递归合并，右侧覆盖左侧。数组整体替换而非合并。
 * @param {object} base
 * @param {object} over
 */
function deepMerge(base, over) {
  if (over === undefined || over === null) return base;
  if (Array.isArray(over)) return over.slice();
  if (typeof over !== 'object') return over;

  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const isPlainObject = v && typeof v === 'object' && !Array.isArray(v);
    const baseIsObject = base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]);
    out[k] = isPlainObject && baseIsObject ? deepMerge(base[k], v) : v;
  }
  return out;
}

/**
 * 读取运行时配置。文件不存在时返回默认值的深拷贝。
 * @param {string} path
 * @returns {object}
 */
export function loadRuntime(path = '/opt/tvbox/runtime.json') {
  const def = structuredClone(DEFAULTS);
  if (!path || !existsSync(path)) return def;

  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (e) {
    throw new Error(`runtime.json 读取失败: ${e.message}`);
  }
  try {
    return deepMerge(def, JSON.parse(raw));
  } catch (e) {
    throw new Error(`runtime.json 解析失败: ${e.message}`);
  }
}

// ───────────────────────── S2 源列表抓取与解析 ─────────────────────────

export const DEFAULT_SOURCE_LIST_URL = 'https://juwanhezi.com/jsonlist';

const UA_BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const UA_OKHTTP = 'okhttp/3.12.0';

const SOURCE_ROW_RE =
  /<label[^>]*>([^<]+)<\/label>[\s\S]{0,500}?<input[^>]*value="([^"]+)"[\s\S]{0,500}?data-status="(\d+)"[\s\S]{0,200}?data-speed="(\d+)"/g;

/**
 * 解析 juwanhezi 源列表页。抓不到任何线路时抛错 ——
 * 页面改版或被拦截时静默返回空数组会导致发布空配置覆盖线上。
 * @param {string} html
 * @returns {Array<{name: string, url: string, status: number, speed: number}>}
 */
export function parseSourceListHtml(html) {
  const rows = [];
  for (const m of String(html).matchAll(SOURCE_ROW_RE)) {
    rows.push({
      name: m[1].trim(),
      url: m[2].trim(),
      status: Number(m[3]),
      speed: Number(m[4]),
    });
  }
  if (rows.length === 0) {
    throw new Error(
      'SourceListEmpty: 未从源列表页解析到任何线路，页面可能已改版或被网络拦截'
    );
  }
  return rows;
}

/**
 * 抓取源列表并返回其中正常（status===0）且去重后的条目。
 *
 * 单仓源与多仓源在站点的两个分页里（`?type=many`），互不重叠，必须一并抓取，
 * 否则输入规模会少掉约 20%。本地包分页（`?type=local`）是网盘分享链接，
 * 不是配置文件，跳过。
 *
 * @param {object} runtime
 * @param {Function} [fetchImpl] 便于测试注入
 * @returns {Promise<Array<{name: string, url: string}>>}
 */
export async function fetchSourceList(runtime, fetchImpl = fetch) {
  const base = String(runtime?.source?.listUrl || DEFAULT_SOURCE_LIST_URL).trim();
  const endpoints = [base];
  if (!/[?&]type=/.test(base)) {
    endpoints.push(base + (base.includes('?') ? '&' : '?') + 'type=many');
  }

  const rows = [];
  const failures = [];
  for (const u of endpoints) {
    try {
      const res = await fetchImpl(u, {
        headers: { 'User-Agent': UA_BROWSER },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      rows.push(...parseSourceListHtml(await res.text()));
    } catch (e) {
      failures.push(`${u} -> ${e.message}`);
    }
  }

  if (rows.length === 0) {
    throw new Error('SourceListEmpty: 所有源列表分页均未解析到线路。' + failures.join(' | '));
  }

  const seen = new Set();
  const out = [];
  for (const r of rows) {
    if (r.status !== 0) continue;
    if (!/^https?:\/\//i.test(r.url)) continue;
    if (seen.has(r.url)) continue;
    seen.add(r.url);
    out.push({ name: r.name, url: r.url });
  }
  return out;
}

function printHelp() {
  console.log(`tvbox-src v${VERSION} · 多源聚合 + csp 源站测速 + Top 66 输出

用法:
  node daily.mjs                跑完整流程并发布
  node daily.mjs --dry-run      只抓取与统计，不写产物、不发布
  node daily.mjs --verbose      打印每个站点的探测明细
  node daily.mjs --help         显示本帮助

配置:
  /opt/tvbox/runtime.json       运行时参数（也可用 --config 指定）

退出码:
  0  成功（含「发布到 SFTP 失败但本机发布成功」）
  1  失败（源列表为空、配置全部解析失败等）`);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    printHelp();
    return 0;
  }
  console.log(`tvbox-src v${VERSION}（骨架阶段，主流程待接入）`);
  const runtime = loadRuntime();
  console.log(`配置: topN=${runtime.output.topN} 并发=${runtime.probe.concurrency}`);
  return 0;
}

const isDirectRun =
  process.argv[1] &&
  import.meta.url.toLowerCase() === pathToFileURL(process.argv[1]).href.toLowerCase();

if (isDirectRun) {
  main()
    .then((code) => process.exit(code ?? 0))
    .catch((e) => {
      console.error('运行失败: ' + (e && e.message ? e.message : e));
      process.exit(1);
    });
}
