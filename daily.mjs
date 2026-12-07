#!/usr/bin/env node
/**
 * tvbox-src · 多源聚合 + csp 源站测速 + Top 66 输出
 *
 * 零第三方依赖，只使用 Node >= 18 内置能力。
 * 本文件既是 CLI（直接 node daily.mjs），也是模块（测试里 import 纯函数）。
 */

import { existsSync, readFileSync, mkdirSync, writeFileSync, chmodSync, symlinkSync, unlinkSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { webcrypto, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export const VERSION = '1.0.0';

/** 运行时配置默认值。字段含义见 spec §5.4 */
export const DEFAULTS = {
  source: {
    // juwanhezi 列表之外、实测可用的三个源（ysc 仓库交叉验证）
    extraUrls: [
      { name: '肥猫', url: 'https://6296.kstore.vip/facat.json' },
      { name: '老刘备', url: 'https://raw.liucn.cc/box/m.json' },
      { name: '饭太硬', url: 'http://www.xn--sss604efuw.net/tv' },
    ],
    // 白名单种子源：多仓共识 + 搜索校验过的 CMS API，深探时优先于自动挖掘站。
    // 数组 = 同时吃多份；老配置里的单个字符串仍然兼容。
    luna: {
      enabled: true,
      url: [
        'https://raw.githubusercontent.com/hafrey1/LunaTV-config/main/LunaTV-config.json',
        'https://raw.githubusercontent.com/smallmain/moontv-aggr-config/main/full.json',
        'https://raw.githubusercontent.com/smallmain/moontv-aggr-config/main/lite.json',
      ],
      includeAdult: false,
    },
    // awesome-zhuiju-free：人工精选 TVBox 配置地址清单（spec N2）
    zhuiju: {
      enabled: true,
      url: 'https://raw.githubusercontent.com/laoma528/awesome-zhuiju-free/main/resources/resources.json',
      includeAdult: false,
    },
    // qist/tvbox 的 jsm.json：每天同步的 TVBox 配置合集，蓝光源 csp_YunDuo 从这里提取
    githubBlue: {
      enabled: true,
      url: 'https://raw.githubusercontent.com/qist/tvbox/master/jsm.json',
      api: 'csp_YunDuo',
    },
    // 多仓订阅外部源清单：123.txt 是 UTF-8 明文 {urls:[{name,url}]}，剥注释后可直接解析
    subscriptionList: {
      enabled: true,
      url: 'https://12586.kstore.space/123.txt',
      excludeNames: ['戏曲音乐', '少儿频道', '南风', '二月红', '菜妮丝', '小虎斑'],
    },
    retries: 2,
    lastGoodDir: 'out/last-good',
  },
  // 二进制资源（jar / 伪装图）抓取参数
  asset: { timeoutMs: 30000, retries: 2 },
  output: { topN: 66, maxTtfbMs: 8000, keepRuns: 30, configName: 'Mr.Bone' },
  // 默认黑名单：已知被安全软件标记的恶意/滥用域名（2026-12-02 用户安全软件拦截
  // fs-im-kefu.7moor-fs1.com——木马 spider 挂在七陌客服文件 CDN 上，jar 检测触发）
  filter: { blockedHosts: ['7moor.com', '7moor-fs1.com'], suspiciousWarnOnly: true },
  probe: { concurrency: 16, timeoutMs: 8000, budgetMs: 360000 },
  play: {
    enabled: true,
    deepProbeN: 0,       // 深探上限；0=不限（按 TTFB 顺序探到够 topN 个达标站为止）
    deepBudgetMs: 900000, // 深探时间预算（15 分钟），超了就带着已有结果收工
    hotListSize: 10,     // 豆瓣连载热片数
    minMbps: 0.8,        // 播放吞吐硬淘汰线
    concurrency: 6,      // 站间并发（单站内部仍串行）
    requirePlayable: true, // 没有播放证据不进主榜；不足 topN 就少发
    searchTimeoutMs: 10000,
    totalMs: 0,          // 单站取流总预算；0=自动（3×searchTimeoutMs+2s）
    playbackTimeoutMs: 8000,
    ffprobe: { enabled: true, path: 'ffprobe', timeoutMs: 5000, maxBytes: 262144 },
  },
  // 豆瓣综合首页（第三方 csp_Douban jar，md5 已钉死）；不计入 topN
  featured: {
    enabled: true,
    key: 'mrbone-douban',
    name: 'Mr.Bone·豆瓣',
    type: 3,
    api: 'csp_Douban',
    jar: 'http://w.junce.dpdns.org/pandaQ261201.png;md5;5c98ab9adb1c5ae8aecc03749fc007fb',
    searchable: 0,
    quickSearch: 0,
  },
  publish: {
    publicBaseUrl: '',   // 例 https://fm.785211.xyz；非空才生成多仓 mrbone.json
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
    ftp: {
      enabled: false,
      host: '',
      port: 21,
      user: '',
      password: '',
      remoteDir: '/tvbox',
      secure: true,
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
// UA 阶梯：完整 Chrome UA 会被部分源站判为爬虫直接 403，
// 电视盒子/极简 UA 反而能拿到真实配置（本机与 ysc 仓库双向印证）。
const UA_LADDER = [UA_OKHTTP, 'TVBox/1.0.0', 'Mozilla/5.0'];
// 只有鉴权类拒绝才值得换 UA；5xx / 网络错误换 UA 纯属浪费时间。
const UA_SWITCH_STATUS = new Set([401, 403, 406]);
// 分片被这些状态拒绝时，值得去掉 Referer 再试一次：444 是 nginx 主动断连
// （反爬/防盗链常用），401/403 是鉴权拒绝，三者都可能是 Referer 引起的。
const REFERER_STRIP_STATUS = new Set([401, 403, 444]);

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
const MAX_SOURCE_PAGES = 10;

/** 由列表页地址推出 AJAX 翻页接口地址（同源 /ajax/load） */
function ajaxLoadUrl(base) {
  try {
    const u = new URL(base);
    u.pathname = '/ajax/load';
    u.search = '';
    u.hash = '';
    return u.href;
  } catch {
    return base.replace(/\/jsonlist[\s\S]*$/, '/ajax/load');
  }
}

/** 等待一小段时间，避免翻页过猛触发风控；测试注入实现时默认不等 */
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

export async function fetchSourceList(runtime, fetchImpl = fetch) {
  const base = String(runtime?.source?.listUrl || DEFAULT_SOURCE_LIST_URL).trim();
  const endpoints = [base];
  if (!/[?&]type=/.test(base)) {
    endpoints.push(base + (base.includes('?') ? '&' : '?') + 'type=many');
  }

  const loadUrl = ajaxLoadUrl(base);
  const delayMs = Number(runtime?.source?.pageDelayMs ?? (fetchImpl === fetch ? 300 : 0));
  const rows = [];
  const failures = [];

  for (const u of endpoints) {
    let type = 'one';
    try {
      type = new URL(u).searchParams.get('type') || 'one';
    } catch {
      /* 地址非法时按 one 处理，后面的请求会自然失败 */
    }

    // 第 1 页：HTML 直出
    let firstOk = false;
    try {
      const res = await fetchImpl(u, {
        headers: { 'User-Agent': UA_BROWSER },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      rows.push(...parseSourceListHtml(await res.text()));
      firstOk = true;
    } catch (e) {
      failures.push(`${u} -> ${e.message}`);
    }

    // 首页失败就不再翻该 tab；另一个 tab 照常处理
    if (!firstOk) continue;

    // 第 2 页起：POST /ajax/load，返回空串或解析不到即到末页
    for (let paged = 2; paged <= MAX_SOURCE_PAGES; paged++) {
      await sleep(delayMs);
      const body = new URLSearchParams({
        page: 'source',
        type,
        action: 'load',
        paged: String(paged),
        append: 'list-home',
      }).toString();
      try {
        const res = await fetchImpl(loadUrl, {
          method: 'POST',
          headers: {
            'User-Agent': UA_BROWSER,
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: base,
            'X-Requested-With': 'XMLHttpRequest',
          },
          body,
          signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) {
          failures.push(`${loadUrl} p${paged} -> HTTP ${res.status}`);
          continue;
        }
        const html = await res.text();
        if (!String(html).trim()) break;
        let got;
        try {
          got = parseSourceListHtml(html);
        } catch {
          break;
        }
        rows.push(...got);
      } catch (e) {
        failures.push(`${loadUrl} p${paged} -> ${e.message}`);
        break;
      }
    }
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

  // 列表页之外的固定补充源。本身是配置地址，不需要翻页，
  // 可达性在下一步拉配置时统一验证（失败会走 last-good 兜底）。
  const extras = Array.isArray(runtime?.source?.extraUrls) ? runtime.source.extraUrls : [];
  for (const e of extras) {
    const url = String((e && e.url) || e || '').trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const name = (e && e.name) || url.split('/').filter(Boolean).pop() || url;
    out.push({ name, url });
  }

  // 白名单种子源：裸 API 合成伪配置，走 step2 内联通道，跳过抓配置→解密→提取（spec new-feeds §L1）。
  // 三份源各自独立抓取：一份挂了不影响其余；老 runtime.json 里的字符串 URL 继续可用。
  if (runtime?.source?.luna?.enabled !== false) {
    const rawUrls = runtime?.source?.luna?.url ?? DEFAULTS.source.luna.url;
    const urls = Array.isArray(rawUrls) ? rawUrls : [rawUrls];
    for (const raw of urls) {
      const url = String(raw || '').trim();
      if (!/^https?:\/\//i.test(url)) continue;
      try {
        const res = await fetchImpl(url, {
          headers: { 'User-Agent': UA_BROWSER },
          signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const cfg = lunaToConfig(JSON.parse(await res.text()), {
          includeAdult: runtime?.source?.luna?.includeAdult === true,
        });
        if (!cfg.sites.length) throw new Error('无可用API');
        if (!seen.has(url)) {
          seen.add(url);
          const tag = url.split('/').filter(Boolean).slice(-2).join('/').replace(/\.json$/i, '');
          out.push({ name: `LunaTV/${tag}`, url, config: cfg, seeded: true });
        }
      } catch (e) {
        failures.push(`luna ${url} -> ${e.message}`);
      }
    }
  }

  // awesome-zhuiju-free 精选配置清单 → 常规配置源（spec new-feeds §L2）
  if (runtime?.source?.zhuiju?.enabled !== false) {
    const url = String(runtime?.source?.zhuiju?.url || DEFAULTS.source.zhuiju.url).trim();
    try {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': UA_BROWSER },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = parseZhuijuResources(JSON.parse(await res.text()), {
        includeAdult: runtime?.source?.zhuiju?.includeAdult === true,
      });
      for (const e2 of list) {
        if (seen.has(e2.url)) continue;
        seen.add(e2.url);
        out.push(e2);
      }
    } catch (e) {
      failures.push(`zhuiju ${url} -> ${e.message}`);
    }
  }

  // 空判定放在全部 feed 合并之后：juwanhezi 挂了但其他 feed 可用时不再误停（spec §L4）
  if (out.length === 0) {
    throw new Error('SourceListEmpty: 源列表与全部补充 feed 均未解析到可用源。' + failures.join(' | '));
  }
  return out;
}

/**
 * LunaTV-config 的 api_site → 标准 TVBox config（合成伪配置，走内联通道）。
 * 剔除：🔞 前缀（includeAdult 可放开）、disabled、非 http(s) api。
 * _comment 保留为 remark 字段，供 report 人工参考。
 * @param {object|null} lunaJson
 * @param {{includeAdult?: boolean}} [opts]
 * @returns {{sites: object[]}}
 */
export function lunaToConfig(lunaJson, opts = {}) {
  const includeAdult = opts.includeAdult === true;
  const sites = [];
  const map = lunaJson && typeof lunaJson === 'object' ? lunaJson.api_site : null;
  if (map && typeof map === 'object') {
    for (const [host, s] of Object.entries(map)) {
      if (!s || typeof s !== 'object') continue;
      const api = typeof s.api === 'string' ? s.api.trim() : '';
      const name = typeof s.name === 'string' ? s.name.trim() : '';
      if (!api || !/^https?:\/\//i.test(api)) continue;
      if (!includeAdult && name.startsWith('🔞')) continue;
      if (s.disabled === true) continue;
      sites.push({
        key: 'luna_' + host,
        name: name || host,
        type: 0,
        api,
        remark: typeof s._comment === 'string' ? s._comment.trim() : undefined,
      });
    }
  }
  return { sites };
}

/** 成人关键词：名称或 tags 命中即剔除 */
const ADULT_HINTS = ['伦理', '18+', '成人', '午夜'];

/**
 * awesome-zhuiju-free 的 resources.json → 源列表条目。
 * 只取 tvbox_config 分类；剔除 removed、成人、非法 url。
 * @param {object|null} zhuijuJson
 * @param {{includeAdult?: boolean}} [opts]
 * @returns {Array<{name: string, url: string}>}
 */
export function parseZhuijuResources(zhuijuJson, opts = {}) {
  const includeAdult = opts.includeAdult === true;
  const list = zhuijuJson && Array.isArray(zhuijuJson.resources) ? zhuijuJson.resources : [];
  const out = [];
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    if (r.category !== 'tvbox_config') continue;
    if (r.verification && r.verification.status === 'removed') continue;
    const url = typeof r.url === 'string' ? r.url.trim() : '';
    if (!/^https?:\/\//i.test(url)) continue;
    const name = typeof r.name === 'string' ? r.name.trim() : url;
    const hay = [name, ...(Array.isArray(r.tags) ? r.tags.map(String) : [])].join(' ');
    if (!includeAdult && ADULT_HINTS.some((k) => hay.includes(k))) continue;
    out.push({ name, url });
  }
  return out;
}

/**
 * 识别多仓配置并展开一层子源。普通配置（含 sites）返回 null。
 * 形状：TVBox 多仓 { urls: [{name,url}] } 或 { storeHouse: [{sourceName,sourceUrl}] }。
 * @param {object|null} config
 * @param {{maxSubs?: number}} [opts]
 * @returns {Array<{name: string, url: string}>|null}
 */
export function expandWarehouse(config, opts = {}) {
  const maxSubs = Number(opts.maxSubs) || 20;
  if (!config || typeof config !== 'object') return null;
  if (Array.isArray(config.sites)) return null;

  const raw = Array.isArray(config.urls)
    ? config.urls.map((u) => (u && typeof u === 'object' ? { name: u.name, url: u.url } : null))
    : Array.isArray(config.storeHouse)
      ? config.storeHouse.map((u) => (u && typeof u === 'object' ? { name: u.sourceName, url: u.sourceUrl } : null))
      : null;
  if (!raw) return null;

  const out = [];
  for (const r of raw) {
    const url = r && typeof r.url === 'string' ? r.url.trim() : '';
    if (!/^https?:\/\//i.test(url)) continue;
    const name = (r && typeof r.name === 'string' && r.name.trim()) || url;
    out.push({ name, url });
    if (out.length >= maxSubs) break;
  }
  return out;
}

/**
 * 最终排名结果 → LunaTV api_site 格式（供自部署 LunaTV 订阅）。
 * 只收 CMS 站（非 csp、api 为 http(s)、无 jar）；同域只留排名靠前者。
 * @param {Array<{name?, domain?, type?, api?, jar?}>} rankedEntries
 * @returns {{cache_time: number, api_site: object}}
 */
export function toLunaApiSite(rankedEntries) {
  const apiSite = {};
  for (const e of Array.isArray(rankedEntries) ? rankedEntries : []) {
    if (!e || typeof e !== 'object') continue;
    if (e.type === 3) continue;
    if (e.jar) continue;
    const api = typeof e.api === 'string' ? e.api.trim() : '';
    if (!/^https?:\/\//i.test(api)) continue;
    let domain = typeof e.domain === 'string' ? e.domain.toLowerCase().replace(/^www\./i, '') : '';
    if (!domain) domain = safeHost(api);
    if (!domain || apiSite[domain]) continue;
    apiSite[domain] = {
      name: e.name || domain,
      api,
      detail: new URL(api).origin,
    };
  }
  return { cache_time: 7200, api_site: apiSite };
}

// ───────────────────────── S3 配置拉取与解码 ─────────────────────────

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

/** 去掉开头的 U+FEFF（部分源站返回带 BOM 的 JSON） */
export function stripBom(s) {
  return String(s).replace(/^\uFEFF/, '');
}

/**
 * 剥离 JSON 里的 // 行注释与 块注释，但不动字符串字面量里的 //。
 * 剥离后再收拾残留的尾随逗号，否则 JSON.parse 仍会失败。
 */
export function stripJsonComments(src) {
  const s = String(src);
  let out = '';
  let i = 0;
  let inStr = false;
  let quote = '';
  let escaped = false;

  while (i < s.length) {
    const c = s[i];
    const next = s[i + 1];

    if (inStr) {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) inStr = false;
      i++;
      continue;
    }

    if (c === '"' || c === "'") {
      inStr = true;
      quote = c;
      out += c;
      i++;
      continue;
    }

    if (c === '/' && next === '/') {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }

    if (c === '/' && next === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    out += c;
    i++;
  }

  return out.replace(/,(\s*[}\]])/g, '$1');
}

/**
 * 把 JSON 字符串内部的裸控制字符转义掉。
 * 部分源站直接在字符串里写换行（Gson 宽松模式能读，JSON.parse 不能），
 * 必须先清洗再解析。已有的合法反斜杠转义保持不动。
 */
export function sanitizeJsonControlChars(src) {
  let out = '';
  let inStr = false;
  let escaped = false;
  for (const ch of String(src)) {
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inStr) {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      out += ch;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (inStr && code < 0x20) {
      out += ch === '\n' ? '\\n' : ch === '\r' ? '\\r' : ch === '\t' ? '\\t' : '\\u' + code.toString(16).padStart(4, '0');
    } else {
      out += ch;
    }
  }
  return out;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([0x49, 0x45, 0x4e, 0x44]);

/**
 * 解「伪装图」：正常图片之后追加 `8字符 + ** + base64(明文JSON)`。
 * PNG 走到 IEND chunk 结束，JPEG 取最后一个 FFD9（内部缩略图也含 FFD9）。
 * 解不出返回 null，不猜。
 * @param {Buffer|ArrayBuffer|string} input
 * @returns {string|null} 清洗后的 JSON 文本
 */
export function decodeImageTail(input) {
  let b;
  try {
    b = Buffer.isBuffer(input) ? input : Buffer.from(input);
  } catch {
    return null;
  }
  if (b.length < 8) return null;

  let tailStart = -1;
  if (b.subarray(0, 8).equals(PNG_SIGNATURE)) {
    let p = 8;
    while (p + 12 <= b.length) {
      const len = b.readUInt32BE(p);
      const type = b.subarray(p + 4, p + 8);
      p += 12 + len;
      if (type.equals(PNG_IEND) || p > b.length) break;
    }
    tailStart = p;
  } else if (b[0] === 0xff && b[1] === 0xd8) {
    tailStart = b.lastIndexOf(Buffer.from([0xff, 0xd9])) + 2;
  }
  if (tailStart < 0 || tailStart >= b.length) return null;

  const tail = b.subarray(tailStart).toString('utf8');
  const sep = tail.indexOf('**');
  if (sep < 0) return null;
  try {
    const json = Buffer.from(tail.slice(sep + 2).trim(), 'base64').toString('utf8');
    return sanitizeJsonControlChars(json);
  } catch {
    return null;
  }
}

/** 兼容只提供 text() 的测试假响应与真实 fetch 的 arrayBuffer() */
async function readResponseBody(res) {
  if (typeof res.arrayBuffer === 'function') {
    try {
      return Buffer.from(await res.arrayBuffer());
    } catch {
      /* 落到 text() 兜底 */
    }
  }
  return Buffer.from(await res.text());
}

function hexToBytes(hex) {
  const n = hex.length >> 1;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function hexToStr(hex) {
  let s = '';
  for (let i = 0; i < hex.length; i += 2) {
    s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  }
  return s;
}

function padKey(s, n = 16) {
  return s.length >= n ? s.slice(0, n) : s + '0'.repeat(n - s.length);
}

/**
 * 解 2423 自解密格式：`$#key#$` 内嵌 key 与 iv，密文在中间。
 * 布局（hex 索引）：[0,4)="$#" 的 hex，[4,sep)=key 的 hex，
 * [sep, sep+4)="#$" 的 hex，[sep+4, len-26)=密文，末 26 字符=iv 的 hex。
 * @param {string} raw
 * @returns {Promise<string>} 明文 JSON 字符串
 */
export async function decrypt2423(raw) {
  const s = String(raw).trim();
  const sep = s.indexOf('2324');
  if (!s.startsWith('2423') || sep < 0) {
    throw new Error('不是 2423 格式：缺少 $#key#$ 标记');
  }

  const cipherHex = s.slice(sep + 4, s.length - 26);
  const asStr = hexToStr(s).toLowerCase();
  const keyStr = padKey(asStr.slice(2, sep >> 1));
  const ivStr = padKey(asStr.slice(asStr.length - 13));

  const subtle = webcrypto.subtle;
  const key = await subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(keyStr),
    { name: 'AES-CBC' },
    false,
    ['decrypt']
  );
  const plain = await subtle.decrypt(
    { name: 'AES-CBC', iv: TEXT_ENCODER.encode(ivStr) },
    key,
    hexToBytes(cipherHex)
  );
  return TEXT_DECODER.decode(plain);
}

function parseJsonObject(text, via) {
  const v = JSON.parse(text);
  if (!v || typeof v !== 'object') throw new Error('解析结果不是 JSON 对象');
  return { config: v, via };
}

/** 文件名安全的缓存路径：URL 取 sha1 前 16 位 */
function lastGoodPath(dir, url) {
  return join(dir, createHash('sha1').update(String(url)).digest('hex').slice(0, 16) + '.json');
}

function readLastGood(dir, url) {
  try {
    const p = lastGoodPath(dir, url);
    if (!existsSync(p)) return null;
    const v = JSON.parse(readFileSync(p, 'utf8'));
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

function writeLastGood(dir, url, config) {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(lastGoodPath(dir, url), JSON.stringify(config));
  } catch {
    /* 缓存写失败不影响主流程 */
  }
}

/** 超时/连接错/空响应属瞬态，值得重试；4xx/5xx 与证书错是确定性的 */
function isTransientError(msg) {
  return /timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang|aborted|fetch failed/i.test(String(msg));
}

/**
 * 拉取单个配置源，依次尝试：原文 → 剥注释 → 伪装图 → 2423 解密。
 * 瞬态失败按 retries 重试；全部失败时读 last-good 缓存兜底。
 * @param {string} url
 * @param {Function} [fetchImpl]
 * @param {{retries?: number, lastGoodDir?: string}} [opts]
 * @returns {Promise<{config: object, via: string}>}
 */
export async function fetchConfig(url, fetchImpl = fetch, opts = {}) {
  const { retries = 0, lastGoodDir = '' } = opts;
  const attempts = [];
  let res = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const got = await fetchWithUaLadder(url, fetchImpl, { timeoutMs: 20000 });
    attempts.push(...got.attempts);
    if (got.res && got.res.ok) {
      res = got.res;
      break;
    }
    const last = got.attempts[got.attempts.length - 1] || '';
    if (!isTransientError(last)) break;
  }

  if (!res) {
    if (lastGoodDir) {
      const cached = readLastGood(lastGoodDir, url);
      if (cached) return { config: cached, via: 'cached' };
    }
    throw new Error(`无法解析配置 ${url}: 全部拉取尝试失败 | ${attempts.join(' | ')}`);
  }
  const rawBody = await readResponseBody(res);
  const imageJson = decodeImageTail(rawBody);
  const hadBom = !imageJson && rawBody.length >= 3 && rawBody[0] === 0xef && rawBody[1] === 0xbb && rawBody[2] === 0xbf;
  const stripped = stripBom(imageJson || rawBody.toString('utf8')).trim();

  const finish = (result) => {
    if (lastGoodDir) writeLastGood(lastGoodDir, url, result.config);
    return result;
  };

  if (imageJson) {
    try {
      return finish(parseJsonObject(stripped, 'image'));
    } catch (e) {
      attempts.push('image: ' + e.message);
    }
  }

  try {
    return finish(parseJsonObject(stripped, hadBom ? 'bom' : 'raw'));
  } catch (e) {
    attempts.push('raw: ' + e.message);
  }

  try {
    return finish(parseJsonObject(stripJsonComments(stripped), 'comments'));
  } catch (e) {
    attempts.push('comments: ' + e.message);
  }

  if (stripped.startsWith('2423')) {
    try {
      return finish(parseJsonObject(await decrypt2423(stripped), '2423'));
    } catch (e) {
      attempts.push('2423: ' + e.message);
    }
  }

  throw new Error(`无法解析配置 ${url}: ${attempts.join(' | ')}`);
}

// ───────────────────── S4/S5 规范化与去重 ─────────────────────

/**
 * 把相对地址按配置源地址解析成绝对地址。已是绝对地址时原样返回。
 * @param {string} raw
 * @param {string} base
 * @returns {string}
 */
export function absolutize(raw, base) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  try {
    return new URL(s, base).href;
  } catch {
    return s;
  }
}

/**
 * 规范化单个站点。缺少 key 或 api 的返回 null。
 * @param {object} site
 * @param {string} baseUrl 该站点所属配置源的地址
 * @param {string} globalJar 全局 spider
 * @returns {object|null}
 */
export function normalizeSite(site, baseUrl, globalJar = '') {
  if (!site || typeof site !== 'object') return null;
  const key = typeof site.key === 'string' ? site.key.trim() : '';
  const api = typeof site.api === 'string' ? site.api.trim() : '';
  if (!key || !api) return null;

  const out = { ...site, key, api };

  // jar：空则继承全局；assets:// 是 APK 内置资源，通用客户端拿不到
  const rawJar = typeof site.jar === 'string' ? site.jar.trim() : '';
  if (!rawJar) {
    out.jar = globalJar ? absolutize(globalJar, baseUrl) : '';
    out.jarUnusable = false;
  } else if (/^assets:\/\//i.test(rawJar)) {
    out.jar = '';
    out.jarUnusable = true;
  } else {
    out.jar = absolutize(rawJar, baseUrl);
    out.jarUnusable = false;
  }

  // ext：字符串则绝对化，对象（如 {site:[...]}）原样保留
  if (typeof site.ext === 'string' && site.ext.trim()) {
    out.ext = absolutize(site.ext, baseUrl);
  } else if (site.ext && typeof site.ext === 'object') {
    out.ext = site.ext;
  } else {
    out.ext = '';
  }

  return out;
}

/**
 * 汇总多个配置源的站点，做规范化 + key 去重。
 * @param {Array<{url: string, name?: string, config: object}>} configs
 * @returns {{sites: object[], stats: object}}
 */
export function collectSites(configs) {
  const stats = {
    configs: configs.length,
    skippedConfigs: 0,
    rawSites: 0,
    droppedSites: 0,
  };
  const sites = [];
  const keyCount = new Map();

  for (const item of configs) {
    const list = item?.config?.sites;
    if (!Array.isArray(list)) {
      stats.skippedConfigs++;
      continue;
    }
    const globalJar = typeof item.config.spider === 'string' ? item.config.spider : '';

    for (const raw of list) {
      stats.rawSites++;
      const norm = normalizeSite(raw, item.url, globalJar);
      if (!norm) {
        stats.droppedSites++;
        continue;
      }
      norm.sourceUrl = item.url;
      norm.sourceName = item.name || '';
      // 白名单种子源：深探池排序时优先，避免被自动挖掘的低质站挤到后面
      norm.seeded = item.seeded === true;

      const seen = keyCount.get(norm.key) || 0;
      keyCount.set(norm.key, seen + 1);
      if (seen > 0) norm.key = `${norm.key}-${seen + 1}`;

      sites.push(norm);
    }
  }

  stats.dedupedSites = sites.length;
  return { sites, stats };
}

// ───────────────────────── S6 jar 可达性检测 ─────────────────────────

/**
 * 并发探测 jar 是否可下载。空串、assets://、非法地址直接判 false 且不发请求。
 * 同一个 URL 只探测一次。
 * @param {string[]} urls
 * @param {Function} [fetchImpl]
 * @returns {Promise<Map<string, boolean>>}
 */
export async function checkJars(urls, fetchImpl = fetch) {
  const result = new Map();
  const todo = [];

  for (const raw of urls) {
    const u = String(raw || '').trim();
    if (result.has(u)) continue;
    if (!/^https?:\/\//i.test(u)) {
      result.set(u, false);
      continue;
    }
    result.set(u, false);
    todo.push(u);
  }

  let idx = 0;
  const worker = async () => {
    while (idx < todo.length) {
      const u = todo[idx++];
      try {
        const res = await fetchImpl(u, {
          method: 'GET',
          headers: { 'User-Agent': UA_OKHTTP, Range: 'bytes=0-0' },
          signal: AbortSignal.timeout(10000),
        });
        result.set(u, !!res.ok);
      } catch {
        result.set(u, false);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(8, todo.length) }, worker));
  return result;
}

// ─────────────────── S7 csp 源站提取（核心） ───────────────────

/** 需自备网盘凭证，硬剔除：站点本身没有内容，靠用户自己的 token 才能工作 */
const PAN_A = new Set([
  'PanQuark', 'PanAli', 'PanUC', 'PanUc', 'PanBaidu', 'PanXunlei', 'PanTianyi',
  'Pan123', 'PanGuangya', 'PanConfigGuard', 'MyPanGuard', 'MyDriveGuard',
  'AListGuard', 'WebDAVGuard', 'EmbyGuard', 'EmbyDiyGuard', 'FakeAi115ShareGuard',
]);

/** 分享搜索与磁力：探测后直接丢弃，不进榜也不单列（FongMi 放不了） */
const PAN_B = new Set([
  'PanWebShare', 'PanWebShare123', 'PanWebShareKF', 'PanWebQu', 'PanSou',
  'SixVGuard', 'JPJGuard', 'BttwooGuard', 'SeedhubGuard', 'Jianpian', 'New6v',
  'Xunlei8', 'MeijuMi',
]);

/**
 * 判定 csp 解析器是否属于网盘类。
 * @param {string} api 形如 csp_PanQuark
 * @returns {'A'|'B'|null}
 */
export function classifyPan(api) {
  const name = String(api || '').replace(/^csp_/, '');
  if (PAN_A.has(name)) return 'A';
  if (PAN_B.has(name)) return 'B';
  return null;
}

const MAX_EXT_DEPTH = 3;

/** 明显不能作为影视源站的地址：本机、内网、无域名 */
function isUnusableHost(host) {
  if (!host) return true;
  const h = host.split(':')[0].toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0') return true;
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (h === 'example.com' || h.endsWith('.local')) return true;
  return false;
}

/**
 * 把一个「配置文件地址」拉下来，读出其中声明的源站。
 * 只认 主页url / homeUrl，读不到就返回 null —— 不做猜测。
 */
async function readHomeUrlFromConfig(url, fetchJson, depth) {
  if (!fetchJson || depth > MAX_EXT_DEPTH) return null;
  try {
    const cfg = await fetchJson(url);
    if (!cfg || typeof cfg !== 'object') return null;
    const home = cfg['主页url'] || cfg.homeUrl || cfg.homeUrl_home;
    if (typeof home === 'string' && /^https?:\/\//i.test(home.trim())) return home.trim();
  } catch {
    /* 拉不到或不是 JSON：调用方决定如何降级 */
  }
  return null;
}

/**
 * 从配置对象里挑第一个标准 CMS 接口。
 * 含 {cateId}/{catePg} 的是网页采集模板，不是 API，必须跳过。
 */
function pickCmsApiFromConfig(cfg) {
  const sites = Array.isArray(cfg && cfg.sites) ? cfg.sites : [];
  for (const s of sites) {
    const api = String((s && s.api) || '').trim();
    if (/^https?:\/\//i.test(api) && !/\{[a-zA-Z]+\}/.test(api)) return api;
  }
  return null;
}

/**
 * 从 ext 指向的配置里读出真实 CMS api。与 extractOriginFromExt 共用
 * 同一个 fetchJson（调用方传入带缓存的 getJson），不会重复请求。
 * 读不到返回 null —— 这类站只能测首页，标为网页采集型。
 */
export async function extractCmsApiFromExt(ext, baseUrl, fetchJson, depth = 0) {
  if (!fetchJson || depth > MAX_EXT_DEPTH) return null;

  if (typeof ext === 'string') {
    const s = ext.trim();
    if (!s) return null;
    if (/^https?:\/\//i.test(s) || /\.json($|[?#])/i.test(s)) {
      try {
        const cfg = await fetchJson(/^https?:\/\//i.test(s) ? s : absolutize(s, baseUrl));
        return pickCmsApiFromConfig(cfg);
      } catch {
        return null;
      }
    }
    return null;
  }

  if (ext && typeof ext === 'object' && !Array.isArray(ext) && typeof ext.json === 'string' && ext.json.trim()) {
    try {
      const cfg = await fetchJson(absolutize(ext.json, baseUrl));
      return pickCmsApiFromConfig(cfg);
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * 从 ext 里提取源站地址。四类形态分派，提取不到返回 null，不猜。
 *
 * 关键区分：ext 指向「配置文件」时（.json 后缀，或 {json:...}），
 * 必须拉取读 主页url；只有拉不到时才判定失败。
 * 否则会把配置托管站（gh-proxy、kstore 之类）误当成影视源站，
 * 测速就打在了错误对象上。
 *
 * @param {any} ext
 * @param {string} baseUrl 该站点所属配置源地址，用于解析相对路径
 * @param {Function|null} fetchJson (url) => Promise<object>
 * @param {number} [depth]
 * @returns {Promise<string|null>}
 */
export async function extractOriginFromExt(ext, baseUrl, fetchJson, depth = 0) {
  if (ext === null || ext === undefined) return null;
  if (depth > MAX_EXT_DEPTH) return null;

  if (typeof ext === 'string') {
    const s = ext.trim();
    if (!s) return null;

    // 相对路径只可能是配置文件的写法（./XBPQ/x.json）。加密串、解析器内部代号
    // 也长这样但不含 .json，必须在这里挡掉，否则会被拼成一个假 URL 当源站。
    if (!/^https?:\/\//i.test(s)) {
      if (!/\.json($|[?#])/i.test(s)) return null;
      return readHomeUrlFromConfig(absolutize(s, baseUrl), fetchJson, depth);
    }

    if (/\.json($|[?#])/i.test(s)) {
      return readHomeUrlFromConfig(s, fetchJson, depth);
    }

    // 无后缀绝对地址：可能是配置路径（如 https://host/Douban），也可能是源站本身。
    // 有 fetchJson 时先探一次是不是配置，探不到才当源站。
    if (fetchJson && depth === 0) {
      const home = await readHomeUrlFromConfig(s, fetchJson, depth);
      if (home) return home;
    }
    return s;
  }

  if (typeof ext === 'object') {
    if (Array.isArray(ext.site)) {
      const first = ext.site.find((x) => typeof x === 'string' && /^https?:\/\//i.test(x.trim()));
      return first ? first.trim() : null;
    }
    if (typeof ext.url === 'string' && /^https?:\/\//i.test(ext.url.trim())) {
      return ext.url.trim();
    }
    if (typeof ext.json === 'string' && ext.json.trim()) {
      // 显式声明的配置指针，必须按配置解析，不能当源站
      return readHomeUrlFromConfig(absolutize(ext.json, baseUrl), fetchJson, depth + 1);
    }
  }

  return null;
}

/**
 * 对所有 csp 站点解析源站。A 类直接剔除，B 类标记后照常解析。
 * 同一个 ext 只拉取一次。
 *
 * @param {object[]} sites
 * @param {Function|null} fetchJson
 * @returns {Promise<{resolved: Map<string, {origin: string, domain: string, pan: string|null}>, stats: object}>}
 */
export async function resolveCspOrigins(sites, fetchJson) {
  const cache = new Map();
  const resolved = new Map();
  const stats = {
    cspTotal: 0,
    panA: 0,
    panB: 0,
    resolvedCount: 0,
    unresolved: 0,
    nonCsp: 0,
    unusableHost: 0,
    configHost: 0,
    apiResolved: 0,
  };
  const pending = [];

  // 本次抓取用到的配置分发域名。这类域名托管别人的配置，
  // 被误判成源站会导致测速打错对象（实测 gh-proxy / kstore / szyyds 都中过招）。
  const configHosts = new Set();
  for (const s of sites) {
    try {
      configHosts.add(new URL(s.sourceUrl).host.toLowerCase());
    } catch {
      /* 忽略非法 sourceUrl */
    }
  }

  for (const site of sites) {
    const api = String(site.api || '');
    if (!/^csp_/.test(api)) {
      stats.nonCsp++;
      continue;
    }
    stats.cspTotal++;

    const pan = classifyPan(api);
    if (pan === 'A') {
      stats.panA++;
      continue;
    }
    if (pan === 'B') stats.panB++;
    pending.push({ site, pan });
  }

  const getJson = (url) => {
    if (!cache.has(url)) cache.set(url, fetchJson(url));
    return cache.get(url);
  };

  let idx = 0;
  const worker = async () => {
    while (idx < pending.length) {
      const { site, pan } = pending[idx++];
      const origin = await extractOriginFromExt(
        site.ext,
        site.sourceUrl || '',
        fetchJson ? getJson : null
      );
      const api = await extractCmsApiFromExt(
        site.ext,
        site.sourceUrl || '',
        fetchJson ? getJson : null
      );

      let domain = '';
      if (origin) {
        try {
          domain = safeHost(origin);
        } catch {
          domain = '';
        }
      }

      if (!origin) {
        stats.unresolved++;
        continue;
      }
      if (!domain || isUnusableHost(domain)) {
        stats.unusableHost++;
        continue;
      }
      if (configHosts.has(domain)) {
        stats.configHost++;
        continue;
      }

      resolved.set(site.key, { origin, domain, pan, api, kind: api ? 'cms' : 'web' });
      if (api) stats.apiResolved++;
      stats.resolvedCount++;
    }
  };

  await Promise.all(Array.from({ length: Math.min(8, pending.length || 1) }, worker));
  return { resolved, stats };
}

// ───────────────────────── S8 并发测速 ─────────────────────────

const MIN_BODY_BYTES = 1024;

/**
 * 决定一个站点该探测什么地址。
 * csp 站点测已解析出的源站根路径；CMS 站点测 api?ac=list；
 * type3 的脚本站测脚本本身；其余测不了，返回 null。
 *
 * @param {object} site
 * @param {Map<string, {origin: string, domain: string, pan: string|null}>|null} cspOrigins
 * @returns {{url: string, kind: string, domain?: string, pan?: string|null}|null}
 */
export function buildProbeTarget(site, cspOrigins) {
  const api = String(site.api || '').trim();
  const type = Number(site.type);

  if (/^csp_/.test(api)) {
    const r = cspOrigins && cspOrigins.get(site.key);
    if (!r) return null;
    if (r.api) {
      const a = r.api;
      return {
        url: a + (a.includes('?') ? '&ac=list' : '?ac=list'),
        kind: 'cms',
        domain: r.domain,
        pan: r.pan || null,
        origin: r.origin,
      };
    }
    return { url: r.origin, kind: 'csp', domain: r.domain, pan: r.pan || null, origin: r.origin };
  }

  if (type === 0 || type === 1 || type === 2) {
    if (!/^https?:\/\//i.test(api)) return null;
    return { url: api + (api.includes('?') ? '&ac=list' : '?ac=list'), kind: 'cms' };
  }

  if (type === 3) {
    if (/^https?:\/\//i.test(api)) return { url: api, kind: 'script' };
    return null;
  }

  return null;
}

/** 豆瓣 episodes_info 是否表示「正在连载」（只认 更新至X集） */
export function isOngoing(info) {
  return /^更新至第?\s*\d+\s*集$/i.test(String(info == null ? '' : info).trim());
}

const DOUBAN_FEEDS = [
  { tag: '热门', sort: 'recommend' },
  { tag: '国产剧', sort: 'time' },
];
// 单次只返 20 条，连载中的更少（实测 20 条里只有 4 部在更），拉多页才够 10 部热片
const DOUBAN_PAGE_SIZE = 20;
const DOUBAN_PAGES = 3;

function doubanListUrl({ tag, sort }, page) {
  const qs = new URLSearchParams({
    type: 'tv',
    tag,
    sort,
    page_limit: String(DOUBAN_PAGE_SIZE),
    page_start: String(page * DOUBAN_PAGE_SIZE),
  });
  return `https://movie.douban.com/j/search_subjects?${qs.toString()}`;
}

/**
 * 拉豆瓣「热门」+「国产剧按时间」两榜，合并去重。
 * 单个榜单失败不影响另一个；全失败返回 ok=false（调用方走兜底）。
 */
export async function fetchDoubanHot(opts = {}) {
  const { fetchImpl = fetch, timeoutMs = 12000 } = opts;
  const headers = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://movie.douban.com/' };
  const subjects = [];
  const seen = new Set();
  let anyOk = false;

  for (const feed of DOUBAN_FEEDS) {
    for (let page = 0; page < DOUBAN_PAGES; page++) {
      const url = doubanListUrl(feed, page);
      try {
        const { res } = await fetchWithUaLadder(url, fetchImpl, { timeoutMs, headersOverride: headers });
        if (!res || !res.ok) break; // 该榜后续页也拿不到，换下一个榜
        const body = await withTimeout(res.text(), timeoutMs);
        const j = JSON.parse(body);
        const list = Array.isArray(j && j.subjects) ? j.subjects : [];
        if (!list.length) break;
        anyOk = true;
        for (const s of list) {
          const title = String((s && s.title) || '').trim();
          if (!title || seen.has(title)) continue;
          seen.add(title);
          subjects.push({ title, info: String((s && s.episodes_info) || '') });
        }
      } catch {
        /* 单页失败跳过 */
      }
    }
  }
  return { ok: anyOk, subjects, source: 'douban' };
}

/** 从豆瓣片单里挑正在连载的前 N 部，作为热片搜索词 */
export function buildHotList(subjects, n = 10) {
  const out = [];
  const seen = new Set();
  for (const s of subjects || []) {
    const title = String((s && (s.title || s.name)) || '').trim();
    const info = String((s && (s.info || s.episodes_info)) || '');
    if (!title || seen.has(title)) continue;
    if (!isOngoing(info)) continue;
    seen.add(title);
    const m = info.match(/(\d+)\s*集/);
    out.push({ title, ep: m ? Number(m[1]) : null });
    if (out.length >= n) break;
  }
  return out;
}

/**
 * 在单个 CMS 站搜索一部热片，精确匹配片名。
 * 返回 {hit, time, ep, ongoing, error}，不抛错。
 */
export async function searchOne(api, title, opts = {}) {
  const { fetchImpl = fetch, timeoutMs = 10000 } = opts;
  const base = String(api || '').trim();
  const url = base + (base.includes('?') ? '&' : '?') + 'ac=detail&wd=' + encodeURIComponent(title);
  const empty = {
    title: String(title || ''), hit: false, time: '', ep: null, ongoing: true,
    error: '', hasResults: false,
  };
  try {
    const { res, attempts } = await fetchWithUaLadder(url, fetchImpl, { timeoutMs });
    if (!res || !res.ok) {
      return { ...empty, error: res ? `HTTP ${res.status}` : attempts.join('; ') || 'fetch failed' };
    }
    const body = await withTimeout(res.text(), timeoutMs);
    let j;
    try {
      j = JSON.parse(body);
    } catch {
      return { ...empty, error: '返回不是 JSON' };
    }
    const list = Array.isArray(j && j.list) ? j.list : [];
    const hit = list.find((x) => String((x && x.vod_name) || '').trim() === String(title).trim());
    // 搜索答了、也给了片单，只是没有这部热片：内容活着，别和「搜索全挂」混为一谈
    if (!hit) return { ...empty, hasResults: list.length > 0 };
    const prog = parseEpisodes(hit.vod_remarks);
    return {
      title: String(title || ''),
      hit: true,
      time: String(hit.vod_time || ''),
      ep: prog.ep,
      ongoing: prog.ongoing,
      error: '',
    };
  } catch (e) {
    return { ...empty, error: String((e && e.message) || e) };
  }
}

/**
 * 对每个站的搜索结果算内容分。返回 Map<key, score>。
 * 集数领先度 = 本站集数 / 全网同片最大集数（防刷按 1.0 截断）；
 * 时效分按 vod_time 距今小时数递减；完结片只计覆盖不计时效与集数。
 * @param {Array<{key: string, searches: Array}>} all
 * @param {{nowMs?: number, total?: number, freshHours?: number[]}} [opts]
 */
export function scoreHotSearch(all, opts = {}) {
  const { nowMs = Date.now(), total = 10 } = opts;
  const out = new Map();

  // 先算全网每部剧的最大集数
  const bestEp = new Map();
  for (const row of all || []) {
    for (const s of row.searches || []) {
      if (!s || !s.hit || !s.ongoing || s.ep == null) continue;
      const t = String(s.title || '');
      if (!t) continue;
      bestEp.set(t, Math.max(bestEp.get(t) || 0, s.ep));
    }
  }

  const freshScore = (time) => {
    const t = Date.parse(String(time || '').replace(/-/g, '/'));
    if (!Number.isFinite(t) || t > nowMs) return 0;
    const hours = (nowMs - t) / 3600000;
    if (hours <= 6) return 1;
    if (hours <= 24) return 0.7;
    if (hours <= 72) return 0.4;
    return 0.1;
  };

  for (const row of all || []) {
    const searches = (row.searches || []).filter((s) => s && s.hit);
    const hits = searches.length;
    const coverage = total > 0 ? Number((hits / total).toFixed(4)) : 0;
    // 「搜索到底问没问到源站」决定 coverage=0 可不可信：
    // error 为空 = 源站确实答了（答「没有」也是一种答案）。9 次全报错时
    // coverage 照样是 0，但那是尺子坏了，不能据此判定站里没片。
    const validSearches = (row.searches || []).filter((s) => s && !s.error).length;
    let freshSum = 0;
    let freshCount = 0;
    let leadSum = 0;
    let leadCount = 0;
    for (const s of searches) {
      if (!s.ongoing) continue; // 完结片不参与时效与集数
      freshSum += freshScore(s.time);
      freshCount++;
      if (s.ep != null && bestEp.get(s.title)) {
        leadSum += Math.min(1, s.ep / bestEp.get(s.title));
        leadCount++;
      }
    }
    out.set(row.key, {
      coverage,
      hits,
      validSearches,
      freshnessScore: freshCount ? Number((freshSum / freshCount).toFixed(4)) : 0,
      leadScore: leadCount ? Number((leadSum / leadCount).toFixed(4)) : 0,
      evaluated: freshCount > 0,
    });
  }
  return out;
}

/**
 * 判断 host 是否命中黑名单规则。
 * 裸域匹配自身与所有子域；*. 前缀只匹配子域；IP 精确匹配。
 * 不做通配前缀（127.* 之类故意不支持）。
 */
export function matchHost(host, pattern) {
  const h = String(host || '').trim().toLowerCase().split(':')[0].replace(/\.$/, '');
  const p = String(pattern || '').trim().toLowerCase().split(':')[0].replace(/\.$/, '');
  if (!h || !p) return false;
  if (p.startsWith('*.')) {
    const base = p.slice(2);
    return h.endsWith('.' + base) && h !== base;
  }
  return h === p || h.endsWith('.' + p);
}

/** 从 URL 提取 host 并判断是否被任一规则屏蔽 */
export function isBlocked(url, patterns) {
  let host;
  try {
    host = new URL(String(url)).host;
  } catch {
    return false;
  }
  return (patterns || []).some((p) => matchHost(host, p));
}

const SUSPICIOUS_HIGH = [
  { re: /eval\s*\(\s*atob\s*\(/i, tag: 'eval(atob(' },
  { re: /document\.write\s*\(\s*unescape\s*\(/i, tag: 'document.write(unescape(' },
  { re: /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*d\s*\)/i, tag: 'packer 混淆' },
];

const SUSPICIOUS_WORDS = ['木马', '后门', 'trojan', 'malware', '病毒查杀', '已被入侵', 'hacked', '博彩', '时时彩', '开户送'];
const MAX_SCAN_BYTES = 512 * 1024;

/**
 * 扫描页面 HTML 的可疑挂马特征。权重制：高危单项 2 分，普通词 1 分，累计 ≥2 判可疑。
 * 只对 text/html 且 ≤512KB 的正文扫描，非 HTML 直接跳过。
 * 只标不删 —— 调用方决定是否影响排序。
 */
export function scanSuspicious(body, contentType) {
  const empty = { suspicious: false, score: 0, reasons: [] };
  const ct = String(contentType || '').toLowerCase();
  if (ct && !ct.includes('html')) return empty;
  const text = String(body == null ? '' : body);
  if (!text || text.length > MAX_SCAN_BYTES) return empty;

  let score = 0;
  const reasons = [];
  for (const f of SUSPICIOUS_HIGH) {
    if (f.re.test(text)) {
      score += 2;
      reasons.push(f.tag);
    }
  }
  // 隐藏 iframe
  if (/<iframe\b[^>]*>/i.test(text) && /display\s*:\s*none|width\s*=\s*["']?\s*0|height\s*=\s*["']?\s*0/i.test(text)) {
    score += 2;
    reasons.push('隐藏 iframe');
  }
  // 强制跳转劫持
  if (/window\.location\.replace/i.test(text) && /top\.location/i.test(text)) {
    score += 2;
    reasons.push('跳转劫持');
  }
  const lower = text.toLowerCase();
  let wordHits = 0;
  for (const w of SUSPICIOUS_WORDS) {
    if (lower.includes(w)) {
      wordHits++;
      if (reasons.length < 8) reasons.push(w);
    }
  }
  score += wordHits;
  return { suspicious: score >= 2, score, reasons };
}

/**
 * 解析 vod_remarks 的剧集进度。电影类标记返回 ep=null，不参与剧集评分。
 * @returns {{ep: number|null, total: number|null, ongoing: boolean}}
 */
export function parseEpisodes(remarks) {
  const s = String(remarks == null ? '' : remarks).trim();
  if (!s) return { ep: null, total: null, ongoing: true };
  const done = /完结|全集/.test(s) || /^全\s*\d+\s*集$/.test(s) || /^\d+\s*集全$/.test(s);
  const m = s.match(/(?:更新至?|第)?\s*(\d{1,4})\s*集/);
  const ep = m ? Number(m[1]) : null;
  const totalM = s.match(/共\s*(\d{1,4})\s*集/);
  const total = totalM ? Number(totalM[1]) : done && ep !== null ? ep : null;
  if (ep === null && !done) return { ep: null, total: null, ongoing: true };
  return { ep, total, ongoing: !done };
}

/** 从 vod_play_url 里取第一个 http(s) 播放地址（# 分段，$ 或 $$$ 分隔集名与地址） */
export function extractFirstPlayUrl(raw) {
  const s = String(raw == null ? '' : raw);
  const parts = s.split(/[#$]+/);
  for (const p of parts) {
    const t = p.trim();
    if (/^https?:\/\//i.test(t)) return t;
  }
  // 有些源把 URL 直接写进段里但前面带中文集名，上面按 $/# 拆已覆盖；
  // 这里再兜底扫一次连续 http URL。
  const m = s.match(/https?:\/\/[^\s#$]+/i);
  return m ? m[0] : null;
}

/**
 * 拉 CMS 站点的详情接口 ac=detail&pg=1，供播放测速与热片评分复用。
 * 不抛错，任何失败都返回 {ok:false, list:[], error}。
 * @param {string} api CMS api 根地址
 * @param {{fetchImpl?: Function, timeoutMs?: number}} [opts]
 */
export async function fetchDetail(api, opts = {}) {
  const { fetchImpl = fetch, timeoutMs = 12000 } = opts;
  const url = String(api || '').trim() + (String(api || '').includes('?') ? '&ac=detail&pg=1' : '?ac=detail&pg=1');
  try {
    const { res, attempts } = await fetchWithUaLadder(url, fetchImpl, { timeoutMs });
    if (!res || !res.ok) {
      return { ok: false, list: [], error: res ? `HTTP ${res.status}` : attempts.join('; ') || 'fetch failed' };
    }
    const body = await withTimeout(res.text(), timeoutMs);
    let j;
    try {
      j = JSON.parse(body);
    } catch {
      return { ok: false, list: [], error: '返回不是 JSON' };
    }
    const rawList = Array.isArray(j && j.list) ? j.list : [];
    const list = rawList.map((it) => {
      const prog = parseEpisodes(it && it.vod_remarks);
      return {
        name: String((it && it.vod_name) || '').trim(),
        time: String((it && it.vod_time) || ''),
        remarks: String((it && it.vod_remarks) || ''),
        ep: prog.ep,
        total: prog.total,
        ongoing: prog.ongoing,
        m3u8: extractFirstPlayUrl(it && it.vod_play_url),
      };
    }).filter((x) => x.name);
    return { ok: list.length > 0, list, error: list.length ? '' : 'list 为空' };
  } catch (e) {
    return { ok: false, list: [], error: String((e && e.message) || e) };
  }
}

/** 判断播放地址是不是「完整」的 m3u8（很多 CMS 列表只给截断的 index.m3u） */
const COMPLETE_M3U8 = /\.m3u8(\?|#|$)/i;

/**
 * 从一个 vod_play_url 里按线路顺序拆出所有地址。
 * 苹果CMS 用 `$$$` 分线路、`#` 分剧集、`$` 分隔集名与地址；
 * 首条线路常常是播放页（无扩展名），真正的 .m3u8 在后一条线路。
 */
function extractPlayUrls(raw) {
  const out = [];
  for (const line of String(raw || '').split(/\$\$\$/)) {
    for (const part of line.split(/[#$]+/)) {
      const t = part.trim();
      const m = t.match(/https?:\/\/[^\s#$]+/i);
      if (m && !out.includes(m[0])) out.push(m[0]);
    }
  }
  return out;
}

/**
 * 单站取流的总时间预算。显式给了就用显式的；否则按 3 个端点
 * 各一份完整超时 + 2s 余量推导，保证最后回退到的根地址端点
 * 也拿得到完整超时，而不是只剩零头被误判成取流失败。
 *
 * @param {number} [timeoutMs] 单次请求超时，默认 12000
 * @param {number} [totalMs] 显式总预算
 * @returns {number} 毫秒
 */
export function derivePlayTotalMs(timeoutMs, totalMs) {
  const t = Number(timeoutMs) > 0 ? Number(timeoutMs) : 12000;
  const given = Number(totalMs);
  return given > 0 ? given : t * 3 + 2000;
}

/**
 * 播放请求的 Referer 用站点根（`https://host/`），不用完整接口地址。
 * 浏览器发 Referer 默认只带 origin，CDN 防盗链也多按域名前缀校验；
 * 传 `.../api.php/provide/vod/?ac=list` 反而容易被判成非法来源。
 *
 * @param {string} api CMS 接口地址
 * @returns {string} 站点根地址（解析失败时原样返回）
 */
export function siteReferer(api) {
  const s = String(api || '').trim();
  try {
    return new URL(s).origin + '/';
  } catch {
    return s;
  }
}

/**
 * 取「可播的 m3u8」。CMS 的列表接口经常不给播放地址、只给被截断的
 * `index.m3u`（少了 8），或者把真地址放在 `$$$` 后面的线路里；
 * 所以：端点回退（videolist → detail → 根）+ 全线路挑完整 m3u8 + ids 详情兜底。
 *
 * @param {string} api CMS api 根地址
 * @param {{fetchImpl?: Function, timeoutMs?: number, probes?: number}} [opts]
 * @returns {Promise<{ok: boolean, m3u8: string, vodName: string, vodId: string,
 *                    via: 'list'|'ids'|'', error: string}>}
 */
export async function fetchPlayUrl(api, opts = {}) {
  const { fetchImpl = fetch, probes = 2 } = opts;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 12000;
  // 端点回退最多试 3 个，每个端点都得有完整超时才公平。
  // 未显式给总预算时按「3 份超时 + 2s 余量」推导：否则前两个端点各耗满一个
  // timeoutMs 后，第 3 个端点只剩零头，只有它才通的慢站会被误判失败。
  const totalMs = derivePlayTotalMs(timeoutMs, opts.totalMs);
  const base = String(api || '').trim();
  const fail = (error) => ({ ok: false, m3u8: '', vodName: '', vodId: '', via: '', error });
  if (!/^https?:\/\//i.test(base)) return fail('api 不是 http 地址');

  // 端点回退 + ids 探测最坏会放大成多次请求，用一个总预算兜住单站耗时。
  // 下限只留 500ms（单次请求的最小可用额度），不设更高地板——显式配置要能被尊重。
  const deadline = Date.now() + Math.max(500, totalMs);
  const remaining = () => deadline - Date.now();
  const budgetTimeout = () => Math.max(500, Math.min(timeoutMs, remaining()));

  const withQuery = (qs) => {
    const [path, query = ''] = base.split('?');
    const params = new URLSearchParams(query);
    for (const [k, v] of new URLSearchParams(qs)) params.set(k, v);
    const s = params.toString();
    return s ? `${path}?${s}` : path;
  };
  // reachable=false 表示域名层就没通（超时/连接失败/非 JSON）——同域名的其他端点
  // 必然同样不通，再试只是把超时叠成两三倍；reachable=true 但没数据才值得换端点。
  const fetchList = async (url) => {
    if (remaining() <= 0) return { list: null, reachable: false };
    const t = budgetTimeout();
    let res;
    try {
      const r = await fetchWithUaLadder(url, fetchImpl, { timeoutMs: t });
      res = r.res;
      // 只有「域名层就没通」才值得短路剩余端点（同域名必然一样不通）
      if (!res) return { list: null, reachable: r.reached === true };
    } catch {
      return { list: null, reachable: false };
    }
    if (!res.ok) return { list: null, reachable: true };
    // 正文异常（HTML 错误页 / WAF 拦截 / 读取超时）只说明这个端点不给 JSON，
    // 同域名的 ac=detail 或根地址仍可能正常 —— 不能当「接口不可达」直接放弃。
    try {
      const body = await withTimeout(res.text(), t);
      const j = JSON.parse(body);
      return { list: Array.isArray(j && j.list) ? j.list : null, reachable: true };
    } catch {
      return { list: null, reachable: true };
    }
  };

  const probesN = Math.max(1, probes);
  const triedIds = new Set(); // 多个端点返回同一批 id 时，ids 详情只取一次

  // 不同苹果CMS认的参数不一样：videolist 最常带播放地址，detail 兜底，最后试根地址。
  // 实测 hhzyapi：ac=detail&pg=1 超时，ac=videolist 直接给播放地址。
  const tryEntries = async (items) => {
    for (const it of items.slice(0, probesN)) {
      const vodName = String((it && it.vod_name) || '');
      const vodId = it && it.vod_id != null ? String(it.vod_id) : '';
      const directUrls = extractPlayUrls(it && it.vod_play_url);
      const direct = directUrls.find((u) => COMPLETE_M3U8.test(u));
      if (direct) {
        return { ok: true, m3u8: direct, vodName, vodId, via: 'list', error: '' };
      }
      if (!vodId || triedIds.has(vodId)) continue;
      triedIds.add(vodId);
      const one = await fetchList(withQuery('ac=detail&ids=' + encodeURIComponent(vodId)));
      const hit = one.list && one.list[0];
      const fullUrls = hit ? extractPlayUrls(hit.vod_play_url) : [];
      const full = fullUrls.find((u) => /^https?:\/\//i.test(u) && COMPLETE_M3U8.test(u));
      if (full) {
        return { ok: true, m3u8: full, vodName, vodId, via: 'ids', error: '' };
      }
    }
    return null;
  };

  for (const qs of ['ac=videolist&pg=1', 'ac=detail&pg=1', '']) {
    if (remaining() <= 0) break;
    const got = await fetchList(qs ? withQuery(qs) : base);
    // 域名层不通就别换端点了：三个端点同域名，后两个必然一样不通
    if (!got.reachable) return fail('接口不可达');
    if (!got.list || !got.list.length) continue;
    const hit = await tryEntries(got.list);
    if (hit) return hit;
  }
  return fail(remaining() <= 0 ? '超时预算用尽' : '未取到 m3u8');
}

/**
 * 解析 m3u8 索引：返回绝对分片地址；含 EXT-X-STREAM-INF 的是 master 列表，
 * 首个子列表当作播放目标，交给调用方再跟一层。
 */
export function parseM3u8(text, baseUrl) {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim());
  const segments = [];
  let isMaster = false;
  let expectUri = false;
  let resolution = null;
  let firstStreamInfSeen = false;
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('#')) {
      if (/^#EXT-X-STREAM-INF/i.test(line)) {
        isMaster = true;
        // 只认第一个 STREAM-INF 的分辨率，与「首个子列表即播放目标」保持一致。
        // 第一个码流没写 RESOLUTION 就交给 ffprobe，绝不能拿后面码流的清晰度顶上
        // ——否则低码流会被标成 1080p，白拿 28% 的清晰度系数。
        if (!firstStreamInfSeen) {
          firstStreamInfSeen = true;
          const m = line.match(/RESOLUTION=(\d+)x(\d+)/i);
          if (m) resolution = { width: Number(m[1]), height: Number(m[2]) };
        }
      }
      continue;
    }
    if (expectUri) {
      // master 列表只取第一个子 m3u8，其余忽略
      if (!isMaster || segments.length === 0) segments.push(absolutize(line, baseUrl));
      expectUri = false;
      continue;
    }
    segments.push(absolutize(line, baseUrl));
  }
  // 普通媒体列表：expectUri 始终 false，上面已全部收进 segments；
  // 这里去掉 master 场景里因 STREAM-INF 标记产生的多余项（只保留第一个）。
  return { segments: isMaster ? segments.slice(0, 1) : segments, isMaster, resolution };
}

/** 吞吐分档。0.8Mbps 是硬淘汰线，低于它连标清都喂不饱。 */
export function classifyThroughput(mbps) {
  if (!(mbps >= 0.8)) return { level: 'fail', playable: false };
  if (mbps >= 4) return { level: 'excellent', playable: true };
  if (mbps >= 2) return { level: 'good', playable: true };
  return { level: 'pass', playable: true };
}

/** 是否为 TLS 证书类错误 */
function isCertError(e) {
  const code = String((e && e.cause && e.cause.code) || (e && e.message) || '');
  return /CERT_|SELF_SIGNED|UNABLE_TO_GET_ISSUER/i.test(code);
}

/** 跑 ffprobe 取首个视频流宽高，返回原始 stdout（"1920,1080"） */
function defaultFfprobe(file, { path = 'ffprobe', timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try {
      p = spawn(path, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]);
    } catch (e) {
      reject(e);
      return;
    }
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch { /* 已退出 */ }
      reject(new Error('ffprobe 超时'));
    }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(String(err).trim() || `ffprobe 退出码 ${code}`));
    });
  });
}

/** 解析 ffprobe csv 输出 "宽,高" */
function parseFfprobeSize(stdout) {
  const m = String(stdout || '').match(/(\d+)\s*,\s*(\d+)/);
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * 用首片字节跑 ffprobe 兜底拿分辨率。临时文件用完即删。
 * ENOENT 返回 missing:true，由调用方标记降级，不抛错。
 */
async function probeHeightByFfprobe(bytes, cfg, impl) {
  const timeoutMs = Number(cfg.timeoutMs || 5000);
  const file = join(tmpdir(), `tvbox-head-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.bin`);
  try {
    writeFileSync(file, bytes);
    const out = await withTimeout(
      Promise.resolve(impl(file, { path: cfg.path || 'ffprobe', timeoutMs })),
      timeoutMs + 1500
    );
    const size = parseFfprobeSize(out);
    return size ? { ...size, missing: false } : { missing: false };
  } catch (e) {
    const code = String((e && e.code) || '');
    return { missing: code === 'ENOENT', error: String((e && e.message) || e) };
  } finally {
    try { unlinkSync(file); } catch { /* 临时文件可能已被清 */ }
  }
}

/**
 * 播放测速：拉 m3u8 索引 → 抽首/中/尾分片 → 各读一小段算吞吐。
 * 只读每片前 maxBytesPerSegment 字节（默认 512KB），不下载整片，资源占用极低。
 * HTTPS 证书过期自动降级 HTTP 重试索引。
 * @returns {Promise<{ok:boolean, mbps:number, indexTtfbMs:number, firstSegTtfbMs:number,
 *                    segOk:number, segTotal:number, certExpired:boolean, level:string, error:string}>}
 */
export async function probePlayback(m3u8Url, opts = {}) {
  const {
    fetchImpl = fetch,
    referer = '',
    timeoutMs = 8000,
    maxBytesPerSegment = 512000,
    minMbps = 0.8,
    concurrency = 3,
    ffprobe = null,
    ffprobeImpl = defaultFfprobe,
  } = opts;
  const headers = { 'User-Agent': UA_OKHTTP, ...(referer ? { Referer: referer } : {}) };
  const result = {
    ok: false, mbps: 0, indexTtfbMs: 0, firstSegTtfbMs: 0,
    segOk: 0, segTotal: 0, certExpired: false, level: 'fail', error: '',
    // index=索引就没拿到（含 200 返回网页），segment=索引没问题但分片下不动。
    // 两者要分开统计：前者是取流环节不可用，后者才是真的播不出来。
    errorKind: '',
    resolution: null, height: undefined, resolutionSource: '',
  };

  let text = null;
  let usedBase = m3u8Url;
  // 索引拉通后用的那组请求头，分片沿用同一组（防盗链基本按同一套规则判索引和分片）
  let chosenHeaders = headers;
  const tried = [];
  const candidates = [m3u8Url];
  if (String(m3u8Url).startsWith('https://')) candidates.push(String(m3u8Url).replace(/^https:\/\//i, 'http://'));

  // 索引请求头候选。VPS 实测 216 个站取到流、却有 144 个卡在索引 403/444/404，
  // 而之前只有「okhttp + 站点 Referer」这一种头，被拒就判死。
  // 顺序按「最接近 FongMi 真实播放处境」排：先 okhttp+Referer（浏览器行为），
  // 再 okhttp 无 Referer（ExoPlayer 行为），最后才用 TVBox/浏览器 UA 兜底。
  const headerSets = [headers];
  if (referer) headerSets.push({ 'User-Agent': UA_OKHTTP });
  headerSets.push({ 'User-Agent': UA_LADDER[1], ...(referer ? { Referer: referer } : {}) });
  if (referer) headerSets.push({ 'User-Agent': UA_LADDER[1] });
  headerSets.push({ 'User-Agent': UA_BROWSER });

  urlLoop: for (const u of candidates) {
    for (const hs of headerSets) {
      const t0 = Date.now();
      try {
        const res = await withTimeout(
          fetchImpl(u, { headers: hs, signal: AbortSignal.timeout(timeoutMs) }),
          timeoutMs
        );
        result.indexTtfbMs = Date.now() - t0;
        if (!res.ok) {
          result.error = `HTTP ${res.status}`;
          // 404 说明地址本身不对，换请求头没意义，直接换下一个 URL（https→http）
          if (!REFERER_STRIP_STATUS.has(res.status)) continue urlLoop;
          continue;
        }
        text = await withTimeout(res.text(), timeoutMs);
        usedBase = u;
        chosenHeaders = hs;
        break urlLoop;
      } catch (e) {
        tried.push(String((e && e.message) || e));
        if (isCertError(e)) result.certExpired = true;
        let code = e && e.cause && e.cause.code;
        if (!code && /^https:/i.test(u)) code = (String(e.message).match(/CERT_|SELF_SIGNED|UNABLE_TO_GET_ISSUER/)) ? 'CERT_HAS_EXPIRED' : '';
        if (code && !isCertError(e) && !/CERT_|SELF_SIGNED|UNABLE_TO_GET_ISSUER/i.test(String(code))) {
          result.error = String(code);
        }
        // 网络层失败换头也没用，直接换 URL
        continue urlLoop;
      }
    }
  }
  if (text === null) {
    result.error = result.error || tried.join('; ') || '索引拉取失败';
    result.errorKind = 'index';
    return result;
  }

  // 防盗链/WAF 常见手法：索引返回 200 但正文是 HTML 提示页。
  // 不校验就往下走，会把 <html> 的每一行当成分片地址去拼 URL，请求全 404，
  // 最终统计出来是「播不出来」，掩盖了真正的问题「根本没拿到 m3u8」。
  if (!/#EXTM3U/i.test(text)) {
    result.error = '索引不是 m3u8（返回了网页）';
    result.errorKind = 'index';
    return result;
  }

  let parsed = parseM3u8(text, usedBase);
  // master 的分辨率先记下来：跟子列表后会被覆盖成媒体列表（无 RESOLUTION）
  const masterRes = parsed.resolution;
  if (masterRes) {
    result.resolution = masterRes;
    result.height = masterRes.height;
    result.resolutionSource = 'hls';
  }
  if (parsed.isMaster && parsed.segments.length) {
    // 跟一层子列表。子列表拿不到或不是 m3u8，说明根本没拿到可播索引，
    // 不能再把子列表地址当分片去请求——那会把真正的问题记成「分片全败」。
    const subUrl = parsed.segments[0];
    let sub;
    try {
      const res = await withTimeout(
        fetchImpl(subUrl, { headers: chosenHeaders, signal: AbortSignal.timeout(timeoutMs) }),
        timeoutMs
      );
      if (!res.ok) {
        result.error = `子列表 HTTP ${res.status}`;
        result.errorKind = 'index';
        return result;
      }
      sub = await withTimeout(res.text(), timeoutMs);
    } catch (e) {
      result.error = `子列表拉取失败: ${(e && e.message) || e}`;
      result.errorKind = 'index';
      return result;
    }
    if (!/#EXTM3U/i.test(sub)) {
      result.error = '索引不是 m3u8（子列表返回了网页）';
      result.errorKind = 'index';
      return result;
    }
    parsed = parseM3u8(sub, subUrl);
  }
  const segs = parsed.segments;
  result.segTotal = Math.min(segs.length, concurrency);
  if (!segs.length) {
    result.error = '索引里没有分片';
    return result;
  }

  // 抽首 / 中 / 尾，去重后顺序固定
  const picked = [];
  const add = (i) => {
    const s = segs[Math.max(0, Math.min(segs.length - 1, i))];
    if (s && !picked.includes(s)) picked.push(s);
  };
  if (segs.length === 1) add(0);
  else if (segs.length === 2) { add(0); add(1); }
  else { add(0); add(Math.floor(segs.length / 2)); add(segs.length - 1); }
  result.segTotal = picked.length;

  // 分片请求头自适应：索引已经过一轮头选择，这里沿用；若分片仍被 401/403/444 拒，
  // 再试一次去掉 Referer（FongMi/ExoPlayer 播放时默认不发 Referer）。
  let reqHeaders = chosenHeaders;
  if (reqHeaders.Referer && picked.length) {
    const st = await probeStatus(picked[0], reqHeaders, timeoutMs, fetchImpl);
    if (REFERER_STRIP_STATUS.has(st)) {
      const bare = { 'User-Agent': reqHeaders['User-Agent'] || UA_OKHTTP };
      const st2 = await probeStatus(picked[0], bare, timeoutMs, fetchImpl);
      if (st2 === 200 || st2 === 206) reqHeaders = bare;
    }
  }

  const measures = [];
  let firstTtfb = 0;
  // 分片失败的具体原因：HTTP 403（防盗链）、超时、空响应 处置方式完全不同，
  // 统一塞进「所有分片均下载失败」等于把线索丢掉。
  const segFails = [];
  // 首片前若干字节：master 没写 RESOLUTION 时交给 ffprobe 读宽高
  let headBytes = null;
  const measureOne = async (url, idx) => {
    const t0 = Date.now();
    let bytes = 0;
    const keep = idx === 0 ? [] : null;
    try {
      const res = await withTimeout(
        fetchImpl(url, { headers: reqHeaders, signal: AbortSignal.timeout(timeoutMs) }),
        timeoutMs
      );
      if (!res.ok) {
        segFails.push(`HTTP ${res.status}`);
        return;
      }
      const ttfb = Date.now() - t0;
      if (idx === 0) firstTtfb = ttfb;
      const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
      if (!reader) {
        const buf = await withTimeout(res.arrayBuffer(), timeoutMs);
        bytes = buf.byteLength || 0;
        if (keep) keep.push(Buffer.from(buf));
      } else {
        while (bytes < maxBytesPerSegment) {
          const { done, value } = await withTimeout(reader.read(), timeoutMs);
          if (done) break;
          bytes += value.byteLength || value.length || 0;
          if (keep) keep.push(Buffer.from(value));
        }
        if (typeof reader.cancel === 'function') await reader.cancel().catch(() => {});
      }
      if (keep && keep.length) headBytes = Buffer.concat(keep);
      const cost = Date.now() - t0;
      if (cost > 0 && bytes > 0) measures.push({ bytes, cost });
      else segFails.push(bytes > 0 ? '零耗时' : '空响应');
    } catch (err) {
      /* 单片失败只记 segOk，不影响其他片；但要留下原因 */
      segFails.push(segFailLabel(err));
    }
  };

  // 串行小并发，避免对源站瞬间打满；3 片时并发上限即 3
  let workerIdx = 0;
  const workers = Array.from({ length: Math.min(concurrency, picked.length) }, () => {
    return (async () => {
      let i = workerIdx++;
      while (i < picked.length) {
        await measureOne(picked[i], i);
        i = workerIdx++;
      }
    })();
  });
  await Promise.all(workers);

  // master 没给 RESOLUTION 时，用首片字节跑 ffprobe 兜底；失败只降级不报错
  const finishClarity = async () => {
    if (result.resolution) return;
    if (!ffprobe || ffprobe.enabled === false) return;
    if (!headBytes || !headBytes.length) return;
    const capped = headBytes.subarray(0, Number(ffprobe.maxBytes || 262144));
    const got = await probeHeightByFfprobe(capped, ffprobe, ffprobeImpl);
    if (got.missing) {
      result.ffprobeMissing = true;
      return;
    }
    if (got.height) {
      result.height = got.height;
      result.resolution = { width: got.width, height: got.height };
      result.resolutionSource = 'ffprobe';
    }
  };

  result.firstSegTtfbMs = firstTtfb;
  result.segOk = measures.length;
  if (!measures.length) {
    await finishClarity();
    // 只留前两种最有代表性的原因，避免一条错误信息过长
    const uniq = [...new Set(segFails)].slice(0, 2);
    if (uniq.length) result.segFails = uniq;
    result.error = uniq.length ? `分片失败(${uniq.join('/')})` : '所有分片均下载失败';
    result.errorKind = 'segment';
    return result;
  }
  const totalBytes = measures.reduce((a, m) => a + m.bytes, 0);
  const totalCost = measures.reduce((a, m) => a + m.cost, 0);
  result.mbps = totalCost > 0 ? Number((totalBytes * 8 / totalCost / 1000).toFixed(3)) : 0;
  result.level = classifyThroughput(result.mbps).level;
  result.ok = result.segOk === result.segTotal && classifyThroughput(result.mbps).playable;
  if (!result.ok && result.segOk === result.segTotal && result.mbps < minMbps) {
    result.error = `吞吐 ${result.mbps}Mbps 低于 ${minMbps}Mbps 门槛`;
  } else if (!result.ok) {
    result.error = `分片 ${result.segOk}/${result.segTotal} 成功`;
  }
  await finishClarity();
  return result;
}

/**
 * 按 UA 阶梯发请求：okhttp → TVBox → 短浏览器。
 * 仅 401/403/406 才换下一个 UA；网络异常与其他状态码立即结束。
 * fetchConfig 与 probeOne 共用，避免两处 UA 策略漂移。
 * @returns {Promise<{res: any|null, ua: string, ttfbMs: number, attempts: string[]}>}
 */
async function fetchWithUaLadder(url, fetchImpl, { timeoutMs = 20000, headersOverride = null } = {}) {
  const started = Date.now();
  const attempts = [];
  const ladder = headersOverride ? [''] : UA_LADDER; // 显式 headers 时不再套 UA 阶梯
  for (const ua of ladder) {
    const t0 = Date.now();
    let res;
    try {
      res = await withTimeout(
        fetchImpl(url, {
          headers: { ...(headersOverride || {}), ...(ua ? { 'User-Agent': ua } : {}) },
          signal: AbortSignal.timeout(timeoutMs),
        }),
        timeoutMs
      );
    } catch (e) {
      attempts.push(`拉取(${ua.slice(0, 8)}): ${e.message}`);
      // 只有「域名压根解析不到 / 端口被拒」才算硬失败，其余端点必然同样不通。
      // 超时不算：实测有站 videolist 慢到超时，但 detail 端点几百毫秒就出结果，
      // 把超时当硬失败会直接误杀这类站。
      const code = String(e && (e.code || (e.cause && e.cause.code)) || '');
      const hardFail = /ENOTFOUND|ECONNREFUSED|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH/.test(code);
      return { res: null, ua, ttfbMs: Date.now() - t0, attempts, reached: !hardFail };
    }
    const ttfbMs = Date.now() - t0;
    if (res.ok) return { res, ua, ttfbMs, attempts, reached: true };
    attempts.push(`拉取(${ua.slice(0, 8)}): HTTP ${res.status}`);
    if (!UA_SWITCH_STATUS.has(res.status)) return { res, ttfbMs, attempts, reached: true };
  }
  // 所有 UA 都被拒：域名是通的，只是不给数据，换端点仍可能有效
  return { res: null, ua: UA_LADDER[UA_LADDER.length - 1], ttfbMs: Date.now() - started, attempts, reached: true };
}

/**
 * 抓取二进制资源（jar / 伪装图），校验 PK 头与 md5。
 * 返回统一结构，不抛错——调用方决定是告警退回还是阻断。
 * @param {string} url
 * @param {{expectedMd5?: string, requirePk?: boolean, timeoutMs?: number, retries?: number, fetchImpl?: Function}} opts
 * @returns {Promise<{ok: boolean, buffer?: Buffer, md5?: string, error?: string, md5Mismatch?: boolean}>}
 */
export async function fetchBinaryAsset(url, opts = {}) {
  const {
    expectedMd5 = '', requirePk = false, timeoutMs = 30000, retries = 2,
    fetchImpl = fetch,
  } = opts;
  const tries = Math.max(1, Number(retries) + 1);
  let last = { ok: false, error: '未尝试' };

  for (let i = 0; i < tries; i++) {
    try {
      const { res } = await fetchWithUaLadder(url, fetchImpl, { timeoutMs });
      if (!res) {
        last = { ok: false, error: `HTTP 请求失败（第 ${i + 1} 次）` };
        continue;
      }
      if (!res.ok) {
        last = { ok: false, error: `HTTP ${res.status}` };
        continue;
      }
      const buffer = await readResponseBody(res);
      if (requirePk && !(buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b)) {
        last = { ok: false, error: '非 PK 文件头（可能拿到 HTML 错误页）' };
        continue;
      }
      const md5 = createHash('md5').update(buffer).digest('hex');
      if (expectedMd5 && md5 !== String(expectedMd5).toLowerCase()) {
        return { ok: false, md5, md5Mismatch: true, error: `md5 不符：期望 ${expectedMd5}，实测 ${md5}` };
      }
      return { ok: true, buffer, md5 };
    } catch (e) {
      last = { ok: false, error: String((e && e.message) || e) };
    }
  }
  return last;
}

/**
 * 把分片请求的异常归一成短标签，供失败原因统计。
 * 402/403 多是 CDN 防盗链（Referer/UA 不对），超时是线路或源站慢，两者处置完全不同。
 */
function segFailLabel(err) {
  const name = String((err && err.name) || '');
  const code = String((err && (err.code || (err.cause && err.cause.code))) || '');
  const msg = String((err && err.message) || err || '');
  const all = `${code} ${msg}`;
  if (name === 'TimeoutError' || /timeout/i.test(msg) || /TIMEOUT/i.test(code)) return '超时';
  if (/ECONNRESET|EPIPE|ECONNABORTED|UND_ERR_SOCKET/i.test(all)) return '连接中断';
  if (/ENOTFOUND|EAI_AGAIN/i.test(all)) return 'DNS 失败';
  if (/CERT_|SELF_SIGNED|UNABLE_TO_GET_ISSUER/i.test(all)) return '证书错误';
  if (code) return code;
  return '网络错误';
}

/**
 * 只取状态码的轻量探测：请求 1 字节，不下载不计时。
 * 用来判断「换个请求头能不能通」，避免为了试错把整个分片拉下来。
 */
async function probeStatus(url, headers, timeoutMs, fetchImpl) {
  try {
    const res = await withTimeout(
      fetchImpl(url, {
        headers: { ...headers, Range: 'bytes=0-0' },
        signal: AbortSignal.timeout(timeoutMs),
      }),
      timeoutMs
    );
    return Number((res && res.status) || 0);
  } catch {
    return 0;
  }
}

/** 给不理会 AbortSignal 的 Promise 也加一道超时，避免注入实现时永久悬挂 */
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error(`timeout after ${ms}ms`), { name: 'TimeoutError' })),
      ms
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * 单站探测：只测 TTFB 与响应体大小，不测带宽。
 * @param {string} url
 * @param {{timeoutMs?: number, fetchImpl?: Function}} [opts]
 * @returns {Promise<{url: string, ok: boolean, status: number, ttfbMs: number, bytes: number, error: string}>}
 */
export async function probeOne(url, opts = {}) {
  const { timeoutMs = 8000, fetchImpl = fetch, validate = 'size' } = opts;
  const { res, ttfbMs, attempts } = await fetchWithUaLadder(url, fetchImpl, { timeoutMs });

  if (!res) {
    return { url, ok: false, status: 0, ttfbMs, bytes: 0, error: attempts.join('; ') || 'fetch failed' };
  }
  if (!res.ok) {
    return { url, ok: false, status: res.status, ttfbMs, bytes: 0, error: `HTTP ${res.status}` };
  }

  let body;
  try {
    body = await withTimeout(res.text(), timeoutMs);
  } catch (e) {
    return { url, ok: false, status: res.status, ttfbMs, bytes: 0, error: String((e && e.message) || e) };
  }
  const bytes = body.length;

  if (validate === 'cms') {
    let j = null;
    try {
      j = JSON.parse(body);
    } catch {
      return { url, ok: false, status: res.status, ttfbMs, bytes, error: '返回不是 JSON' };
    }
    const hasList = Array.isArray(j && j.list) && j.list.length > 0;
    const hasClass = Array.isArray(j && j.class) && j.class.length > 0;
    if (!hasList && !hasClass) {
      return { url, ok: false, status: res.status, ttfbMs, bytes, error: 'JSON 里没有非空 list/class' };
    }
    return { url, ok: true, status: res.status, ttfbMs, bytes, error: '' };
  }

  // B · 可疑特征只标不删：仅对 HTML 首页扫描，不影响 ok 与排序
  const warnings = [];
  const ct = String((res.headers && typeof res.headers.get === 'function' && res.headers.get('content-type')) || '');
  if (validate !== 'cms' && (/html/i.test(ct) || /^\s*<!doctype html|^\s*<html/i.test(body))) {
    const scan = scanSuspicious(body.slice(0, 512000), ct || 'text/html');
    if (scan.suspicious) warnings.push('suspicious: ' + scan.reasons.slice(0, 4).join(','));
  }

  if (bytes < MIN_BODY_BYTES) {
    return { url, ok: false, status: res.status, ttfbMs, bytes, error: `内容过小 (${bytes}B)`, warnings };
  }
  return { url, ok: true, status: res.status, ttfbMs, bytes, error: '', warnings };
}

/**
 * 并发池探测。超过整体预算的排队条目直接记超时，不无限等待。
 * @param {Array<{key: string, url: string}>} items
 * @param {{concurrency?: number, timeoutMs?: number, budgetMs?: number, fetchImpl?: Function}} [opts]
 * @returns {Promise<Array<object>>}
 */
export async function probeAll(items, opts = {}) {
  const {
    concurrency = 16,
    timeoutMs = 8000,
    budgetMs = 360000,
    fetchImpl = fetch,
  } = opts;

  const started = Date.now();
  const out = new Array(items.length);
  let idx = 0;

  const worker = async () => {
    while (idx < items.length) {
      const i = idx++;
      const item = items[i];

      if (Date.now() - started > budgetMs) {
        out[i] = {
          key: item.key,
          url: item.url,
          ok: false,
          status: 0,
          ttfbMs: 0,
          bytes: 0,
          error: 'timeout: 超出整体预算',
        };
        continue;
      }

      const r = await probeOne(item.url, {
        timeoutMs,
        fetchImpl,
        validate: item.validate || 'size',
      });
      out[i] = { key: item.key, ...r };
    }
  };

  const workers = Math.min(concurrency, Math.max(items.length, 1));
  await Promise.all(Array.from({ length: workers }, worker));
  return out;
}

// ─────────────────── S9/S10 排序归并与产物组装 ───────────────────

function decorateName(x) {
  const base = String(x.name || x.key || '');
  if (!x.ok) return `${base} [海外不可达]`;
  return `${base} [${(x.ttfbMs / 1000).toFixed(1)}s]`;
}

function compareEntry(a, b) {
  if (a.ok !== b.ok) return a.ok ? -1 : 1;
  if (a.ok && b.ok && a.ttfbMs !== b.ttfbMs) return a.ttfbMs - b.ttfbMs;
  return String(a.key).localeCompare(String(b.key));
}

/** 把 Mbps 映射到 0~1 的播放分（4Mbps 满分，0.8 起算） */
function throughputScore(mbps) {
  const m = Number(mbps);
  if (!(m > 0)) return 0;
  return Math.max(0, Math.min(1, (m - 0.8) / 3.2));
}

/**
 * 清晰度系数：1080p 不打折，越低越扣；未知（没测到）按中性 1.00，不惩罚。
 * 只做乘数，不改 35/20/15/10/10/6/4 的权重结构。
 */
export function clarityFactor(height) {
  const h = Number(height);
  if (!Number.isFinite(h) || h <= 0) return 1;
  if (h >= 1080) return 1;
  if (h >= 720) return 0.97;
  if (h >= 480) return 0.88;
  return 0.78;
}

/**
 * 七维综合评分（满分 100）。播放35 / 领先20 / 热片15 / 时效10 /
 * 首片10 / 接口6 / 完整4。缺失的深度指标不倒扣，只让该项为 0。
 */
export function computeFinalScore(x) {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const throttle = x && x.ok ? 1 : 0.35; // 失败站大幅降权但不归零
  const ttfb = x && x.ttfbMs > 0 ? Math.max(0, Math.min(1, 2000 / x.ttfbMs)) : 0;
  const seg = x && x.segTotal > 0 ? num(x.segOk) / num(x.segTotal) : 0;
  const firstSeg = x && x.firstSegTtfbMs > 0 ? Math.max(0, Math.min(1, 1500 / x.firstSegTtfbMs)) : 0;
  const parts =
    throughputScore(x && x.mbps) * 35 +
    num(x && x.leadScore) * 20 +
    num(x && x.coverage) * 15 +
    num(x && x.freshnessScore) * 10 +
    firstSeg * 10 +
    ttfb * 6 +
    seg * 4;
  return Number((parts * throttle * clarityFactor(x && x.height)).toFixed(2));
}

/**
 * 挑出值得做「取流 + 播放测速」的候选，按 TTFB 升序。
 *
 * 关键：只留 `kind === 'cms'` 的站。type3 脚本站（api 是 .js/.json 配置）
 * 响应只要 20~100ms，比任何 CMS 接口都快，按 TTFB 取前 N 会先被它们占满，
 * 而它们永远产不出 m3u8 —— 2026-12-03 VPS 上「深探 40 只有 3 个可测」就是这个原因。
 *
 * @param {object[]} entries
 * @returns {object[]}
 */
export function selectDeepPool(entries) {
  return (entries || [])
    .filter((x) => x && x.ok && x.pan !== 'B' && x.kind === 'cms' && /^https?:\/\//i.test(x.api || ''))
    .sort((a, b) => {
      // 白名单种子源先探完：它们经过多仓共识 + 搜索校验，命中率远高于自动挖掘站。
      // deepProbeN 有限时尤其关键——否则名额会被先回来的垃圾站占满。
      const sa = a.seeded === true ? 0 : 1;
      const sb = b.seeded === true ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return (Number(a.ttfbMs) || 0) - (Number(b.ttfbMs) || 0);
    });
}

/**
 * 三条硬淘汰：吞吐<0.8Mbps、分片全败、热片覆盖为 0。
 * 深度指标缺失（未做深度探测）的站不淘汰，按原样保留。
 */
export function applyHardElimination(entries, opts = {}) {
  const { minMbps = 0.8, requireHot = false, requirePlayable = false } = opts;
  return (entries || []).filter((x) => {
    if (!x) return false;
    // 网盘/磁力站一律不进榜，显式丢掉，不依赖 requirePlayable 间接淘汰。
    if (x.pan === 'B') return false;
    // 没有真实字节速率 = 没验证过能播；宁缺毋滥，不拿它凑数。
    // 网盘/磁力一样适用：它们本来就进不了榜，早淘汰早让计数说真话。
    if (requirePlayable && !(Number(x.mbps) > 0)) return false;
    if (Number.isFinite(Number(x.mbps)) && Number(x.mbps) > 0 && Number(x.mbps) < minMbps) return false;
    if (Number(x.segTotal) > 0 && Number(x.segOk) === 0) return false;
    // coverage=0 只有在「至少有一次搜索真的问到了源站」时才可信。
    // 搜索接口全挂时 coverage 也是 0，那是尺子坏了，不是站里没片——
    // 字段缺失（老的调用方/测试）按可信处理，保持原行为。
    const hotEvaluable = x.validSearches === undefined ? true : Number(x.validSearches) > 0;
    // 搜索接口答了、能给片单，只是片名对不上热片：按可播放行，不算「没内容」
    if (
      requireHot && hotEvaluable && x.contentAlive !== true &&
      Number.isFinite(Number(x.coverage)) && Number(x.coverage) === 0
    ) return false;
    return true;
  });
}

/**
 * 拆解「达标 → 预估入榜」的漏斗，定位达标站到底死在哪一关。
 * 口径必须与 probeSiteDeep 里的 eligible 判定一致：达标 + 热片 + TTFB + 同域唯一。
 * 按 probed 顺序遍历，和 eligibleDomains「先到先得」的占位顺序一致。
 *
 * @param {object[]} probed
 * @param {{needHot?: boolean, maxTtfb?: number}} [opts]
 * @returns {{playable:number, hotDropped:number, ttfbDropped:number, dupDropped:number, eligible:number, uniqueDomains:number}}
 */
export function explainEligibleFunnel(probed, opts = {}) {
  const { needHot = false, maxTtfb = 8000 } = opts;
  const domains = new Set();
  const r = {
    playable: 0, hotDropped: 0, ttfbDropped: 0, dupDropped: 0,
    eligible: 0, uniqueDomains: 0,
  };
  for (const e of probed || []) {
    if (!e || e.playOk !== true) continue;
    r.playable++;
    if (needHot && !(Number(e.hitCount) > 0) && e.contentAlive !== true) {
      r.hotDropped++; continue;
    }
    if (!(Number(e.ttfbMs) <= maxTtfb)) {
      r.ttfbDropped++; continue;
    }
    const d = e.domain || '';
    if (!d || domains.has(d)) {
      r.dupDropped++; continue;
    }
    domains.add(d);
    r.eligible++;
  }
  r.uniqueDomains = domains.size;
  return r;
}

/**
 * 域名归并 + 分档排序 + Top N。
 *
 * 分两档：存活且在阈值内按 TTFB 升序 → 失败的不剔除只降级排尾并标注。
 * B 类网盘/磁力站直接丢弃（FongMi 放不了，用户明确不要单列）。
 *
 * @param {object[]} entries
 * @param {{topN?: number, maxTtfbMs?: number}} [opts]
 * @returns {{main: object[], blocked: object[]}}
 */
export function rankAndSelect(entries, opts = {}) {
  const { topN = 66, maxTtfbMs = 8000, useScore = false, blockedHosts = [], requirePlayable = false } = opts;

  const candidates = [];
  const blocked = [];
  for (const x of entries) {
    if (!x) continue;
    // 网盘/磁力站：不单列、不进主榜，直接丢弃（FongMi 里放不了，用户明确不要）
    if (x.pan === 'B') continue;
    const domainBlocked = (x.domain || '') && blockedHosts.some((p) => matchHost(x.domain, p));
    if (blockedHosts.length && (domainBlocked || isBlocked(x.api || '', blockedHosts) || isBlocked(x.url || '', blockedHosts))) {
      blocked.push(x);
      continue;
    }
    candidates.push(x);
  }

  // 宁缺毋滥：没有播放证据的站不进主榜（不足 topN 就少发）
  const pool = requirePlayable ? candidates.filter((x) => Number(x.mbps) > 0) : candidates;

  const pick = (list) => {
    const byDomain = new Map();
    for (const x of list) {
      if (!x) continue;
      if (x.ok && x.ttfbMs > maxTtfbMs) continue;
      const d = x.domain || '';
      if (!d) continue;
      const prev = byDomain.get(d);
      // 同域名优先留「已验证可播」的那条，再比 TTFB
      const better = !prev || (() => {
        const av = Number(x.mbps) > 0 ? 1 : 0;
        const bv = Number(prev.mbps) > 0 ? 1 : 0;
        if (av !== bv) return av > bv;
        return compareEntry(x, prev) < 0;
      })();
      if (better) byDomain.set(d, x);
    }
    const sorted = useScore
      ? [...byDomain.values()].sort((a, b) => {
          // 已验证可播的永远排在未验证前面，避免「热片命中高但放不出来」抢榜首
          const av = Number(a.mbps) > 0 ? 1 : 0;
          const bv = Number(b.mbps) > 0 ? 1 : 0;
          if (av !== bv) return bv - av;
          if (a.ok !== b.ok) return a.ok ? -1 : 1;
          if ((Number(b.score) || 0) !== (Number(a.score) || 0)) return (Number(b.score) || 0) - (Number(a.score) || 0);
          return compareEntry(a, b);
        })
      : [...byDomain.values()].sort(compareEntry);
    return sorted.map((x) => ({ ...x, name: decorateName(x) }));
  };

  return { main: pick(pool).slice(0, topN), blocked };
}

/** 只把 FongMi 认识的字段写进产物，内部字段（domain、ttfbMs、来源等）一律不落盘 */
export function buildConfig(entries, spider = '') {
  const sites = entries.map((x) => {
    const out = { key: x.key, name: x.name, type: x.type, api: x.api };
    if (x.ext !== undefined && x.ext !== null && x.ext !== '') out.ext = x.ext;
    if (x.jar) out.jar = x.jar;
    for (const f of ['searchable', 'quickSearch', 'filterable', 'playerType']) {
      if (x[f] !== undefined) out[f] = x[f];
    }
    return out;
  });

  return { spider, sites, parses: [], lives: [], flags: [] };
}

/**
 * 豆瓣 jar 本地化：下载 → 校验钉死的 md5 → 改相对路径随配置发布。
 * 不符或下载失败一律保留远程 URL，绝不静默替换。
 * @param {object} featured runtime.featured
 * @param {Function} [fetchBinary]
 * @param {{timeoutMs?: number, retries?: number}} [assetCfg] runtime.asset
 * @returns {Promise<{jar: string, asset: {name:string, buffer:Buffer}|null, warn: string}>}
 */
export async function localizeFeaturedJar(featured, fetchBinary = fetchBinaryAsset, assetCfg = DEFAULTS.asset) {
  const remote = String((featured && featured.jar) || '').trim();
  if (!remote) return { jar: remote, asset: null, warn: '' };
  const parts = remote.split(';md5;');
  const pinned = (parts[1] || '').split(';')[0].toLowerCase();
  if (!/^[0-9a-f]{32}$/i.test(pinned)) {
    return { jar: remote, asset: null, warn: '豆瓣 jar 缺 md5 锁定，跳过本地化' };
  }
  let name = '';
  try {
    name = new URL(parts[0]).pathname.split('/').pop() || '';
  } catch {
    return { jar: remote, asset: null, warn: '豆瓣 jar URL 非法，跳过本地化' };
  }
  if (!name) return { jar: remote, asset: null, warn: '豆瓣 jar URL 无文件名，跳过本地化' };

  const r = await fetchBinary(parts[0], {
    expectedMd5: pinned,
    timeoutMs: (assetCfg && assetCfg.timeoutMs) || 30000,
    retries: (assetCfg && assetCfg.retries) || 2,
  });
  if (!r || !r.ok || !r.buffer) {
    return { jar: remote, asset: null, warn: `豆瓣 jar 本地化失败：${(r && r.error) || '未知原因'}` };
  }
  return { jar: `./${name};md5;${pinned}`, asset: { name, buffer: r.buffer }, warn: '', local: true };
}

/** 兜底 spider 声明：实测 jsm.json 顶层值，抓不到 jsm 时仍要拿到含 YunDuo 插件的 jar */
export const BLUE_SPIDER_FALLBACK = './jar/spider.jar;md5;eed94600331e52c853b7d62f621967c8';

/** 蓝光源兜底常量：qist/tvbox jsm.json 里 csp_YunDuo 现成条目，抓不到时用 */
export const BLUE_SITE_FALLBACK = {
  key: 'bubu-blue',
  name: '布布·蓝光（固定）',
  type: 3,
  api: 'csp_YunDuo',
  ext: {
    host: 'https://323433ssdfd.top',
    finger: 'WF-2c064bc5b3400788f31b848849bc3a60f835423ba2dfe69d7ea93974c216e4f2',
    aid: 'com.web.player',
    sk: 'WEB-50a8e9c84a1dc05669a692ded99a2dac46527229e607a7be15db88dbc59059d1',
    client: '8f3d2a1c7b6e5d4c9a0b1f2e3d4c5b6a',
    sign: 'ddtvf65f3a83d6d9ad6f',
  },
  searchable: 1,
  quickSearch: 1,
  filterable: 1,
};

/**
 * 每天从 qist/tvbox 的 jsm.json 提取 csp_YunDuo 站点。
 * 按 api 匹配（不按名字），抓不到用兜底常量，绝不返回空 site。
 * @returns {Promise<{site: object, spider: string, source: 'live'|'fallback', error?: string}>}
 */
export async function fetchBlueSource(url, api = 'csp_YunDuo', fetchImpl = fetch) {
  const fallback = () => ({
    site: structuredClone(BLUE_SITE_FALLBACK), spider: BLUE_SPIDER_FALLBACK, source: 'fallback',
  });
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(30000) });
    if (!res || !res.ok) return { ...fallback(), error: `HTTP ${res ? res.status : '无响应'}` };
    const jsm = await res.json();
    const raw = Array.isArray(jsm && jsm.sites)
      ? jsm.sites.find((s) => s && s.api === api) : null;
    const spider = typeof (jsm && jsm.spider) === 'string' ? jsm.spider : '';
    if (!raw) return { ...fallback(), spider, error: `jsm.json 无 ${api} 条目` };
    const site = {
      key: 'bubu-blue',
      name: '布布·蓝光（固定）',
      type: 3,
      api,
      ext: raw.ext !== undefined && raw.ext !== null ? raw.ext : {},
      searchable: raw.searchable !== undefined ? raw.searchable : 1,
      quickSearch: raw.quickSearch !== undefined ? raw.quickSearch : 1,
      filterable: raw.filterable !== undefined ? raw.filterable : 1,
    };
    return { site, spider, source: 'live' };
  } catch (e) {
    return { ...fallback(), error: String((e && e.message) || e) };
  }
}

/**
 * 把 jsm.json 顶层 spider 声明（可能相对路径）绝对化，保留 ;md5; 后缀。
 * @returns {{url: string, declaredMd5: string}}
 */
export function resolveAssetUrl(decl, baseUrl) {
  const raw = String(decl || '').trim();
  const [rawUrl, rest] = raw.split(';md5;');
  const declaredMd5 = (rest || '').split(';')[0].toLowerCase();
  let url = rawUrl;
  try {
    url = new URL(rawUrl, baseUrl).href;
  } catch {
    /* 非法 URL 原样返回，交给下载端报错 */
  }
  return { url, declaredMd5 };
}

/**
 * 蓝光源专属 spider.jar 本地化。md5 与上游声明不符只告警不阻断；
 * 下载失败退回远程 URL，不伪造本地路径。
 * @param {{timeoutMs?: number, retries?: number}} [assetCfg] runtime.asset
 * @returns {Promise<{jar: string, asset: {name, buffer}|null, warn: string, md5: string}>}
 */
export async function localizeSpider(spiderDecl, jsmUrl, fetchBinary = fetchBinaryAsset, assetCfg = DEFAULTS.asset) {
  const { url, declaredMd5 } = resolveAssetUrl(spiderDecl, jsmUrl);
  const remoteJar = `${url}${declaredMd5 ? `;md5;${declaredMd5}` : ''}`;
  if (!url) {
    return { jar: '', asset: null, warn: '上游 spider 声明为空', md5: '' };
  }
  const r = await fetchBinary(url, {
    expectedMd5: '',
    requirePk: true,
    timeoutMs: (assetCfg && assetCfg.timeoutMs) || 30000,
    retries: (assetCfg && assetCfg.retries) || 2,
  });
  if (!r || !r.ok || !r.buffer) {
    return {
      jar: remoteJar,
      asset: null,
      warn: `spider.jar 本地化失败，退回远程：${(r && r.error) || '未知原因'}`,
      md5: '',
    };
  }
  const md5 = r.md5 || createHash('md5').update(r.buffer).digest('hex');
  const warn = declaredMd5 && declaredMd5 !== md5
    ? `spider.jar md5 changed：上游 ${declaredMd5}，实测 ${md5}`
    : '';
  return { jar: `./spider.jar;md5;${md5}`, asset: { name: 'spider.jar', buffer: r.buffer }, warn, md5 };
}

/** 固定站点插到 sites[1]（豆瓣之后），不改 sites[0]，key 重复不插入 */
export function insertPinnedSite(sites, pinned) {
  const list = Array.isArray(sites) ? sites : [];
  if (!pinned || !pinned.key) return { sites: list, added: false, reason: 'missing-pinned' };
  if (list.some((s) => s && s.key === pinned.key)) {
    return { sites: list, added: false, reason: 'duplicate-key' };
  }
  return { sites: [list[0], pinned, ...list.slice(1)].filter(Boolean), added: true };
}

/**
 * 把 featured（豆瓣综合首页）追加到 sites 末尾：不计入 topN，只做附加项。
 * 关闭、缺 api/jar、key 冲突都不追加，返回原因供日志使用。
 * @returns {{sites: object[], added: boolean, reason?: string}}
 */
export function appendFeatured(sites, featured, blockedHosts = []) {
  const list = Array.isArray(sites) ? sites : [];
  if (!featured || featured.enabled === false) return { sites: list, added: false, reason: 'disabled' };
  const api = String(featured.api || '').trim();
  const jar = String(featured.jar || '').trim();
  if (!api || !jar) return { sites: list, added: false, reason: 'missing-api-or-jar' };
  // 第三方 jar 必须自带 md5 锁定，否则内容被替换也发现不了
  if (!/;md5;[0-9a-f]{32}/i.test(jar)) return { sites: list, added: false, reason: 'jar-needs-md5' };
  const jarHost = safeHost(jar.split(';')[0]);
  if (jarHost && Array.isArray(blockedHosts) && blockedHosts.some((p) => matchHost(jarHost, p))) {
    return { sites: list, added: false, reason: 'jar-blocked' };
  }
  const key = String(featured.key || 'mrbone-douban');
  if (list.some((s) => s && s.key === key)) return { sites: list, added: false, reason: 'duplicate-key' };

  const item = {
    key,
    name: String(featured.name || 'Mr.Bone·豆瓣'),
    type: Number(featured.type || 3),
    api,
    jar,
  };
  for (const f of ['ext', 'searchable', 'quickSearch', 'filterable', 'playerType']) {
    if (featured[f] !== undefined) item[f] = featured[f];
  }
  // 放第一位：FongMi 的首页是 config.getHome()（本地已选）或 sites.get(0)，
  // 只有排在最前面，新装/未选过首页的用户进来才直接落到豆瓣综合页
  return { sites: [item, ...list], added: true };
}

/**
 * 抓外部多仓源清单（如 123.txt），按 name 剔除指定项并按 url 去重。
 * 复用 fetchConfig（已支持剥注释 / 伪装图 / 2423），不重写抓取层。
 * 全程不抛错：任何失败返回 fallback 空数组，由调用方决定是否降级。
 * @param {string} url
 * @param {string[]} excludeNames
 * @param {{retries?: number, lastGoodDir?: string, fetchImpl?: Function}} [opts]
 * @returns {Promise<{urls: {name:string,url:string}[], source: string, excluded: number, error?: string}>}
 */
export async function fetchSubscriptionList(url, excludeNames = [], opts = {}) {
  const { retries = 0, lastGoodDir = '', fetchImpl = fetch } = opts;
  const fail = (error) => ({ urls: [], source: 'fallback', excluded: 0, error });
  try {
    const got = await fetchConfig(url, fetchImpl, { retries, lastGoodDir });
    const list = got.config && got.config.urls;
    if (!Array.isArray(list)) return fail('urls 字段不是数组');
    const excludedSet = new Set(
      (Array.isArray(excludeNames) ? excludeNames : []).map((x) => String(x).trim())
    );
    const seen = new Set();
    const urls = [];
    let excluded = 0;
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const link = typeof item.url === 'string' ? item.url.trim() : '';
      if (!name || !link) continue;
      if (excludedSet.has(name)) { excluded += 1; continue; }
      if (seen.has(link)) continue;
      seen.add(link);
      urls.push({ name, url: link });
    }
    return { urls, source: got.via === 'cached' ? 'cached' : 'live', excluded };
  } catch (e) {
    return fail(e && e.message ? e.message : String(e));
  }
}

/**
 * 北京时间（UTC+8）可读时间戳，形如 2026-12-07 06:12:20 +08:00。
 * 不用 toISOString()：那是 UTC，晚上 22 点生成的会显示成前一天，判断“断没断”会被坑。
 * @param {Date} [now]
 * @returns {string}
 */
export function formatBeijingTime(now = new Date()) {
  const d = new Date(new Date(now).getTime() + 8 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
    + ` ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +08:00`;
}

/**
 * FongMi 多仓包装：{generatedAt, urls:[{name,url}]}。FongMi 只认多仓里的 name，
 * 单仓 config.json 顶层的 name 不生效。publicBaseUrl 为空时返回 null（不生成）。
 * externalUrls 传入时跟在我们自己的仓后面（我们的仓排第一，FongMi 默认加载）。
 * generatedAt 供人工查看每日更新是否中断；FongMi 忽略顶层未知字段。
 * @param {string} publicBaseUrl
 * @param {string} name 我们自己的仓名
 * @param {{name:string,url:string}[]} [externalUrls]
 * @param {Date} [now] 仅测试注入，默认取当前时间
 * @returns {{generatedAt: string, urls: {name: string, url: string}[]} | null}
 */
export function buildMrbone(publicBaseUrl, name, externalUrls = [], now = new Date()) {
  const base = String(publicBaseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return null;
  const urls = [{ name: String(name || 'Mr.Bone'), url: `${base}/config.json` }];
  if (Array.isArray(externalUrls)) urls.push(...externalUrls);
  return { generatedAt: formatBeijingTime(now), urls };
}

/** 生成人读报告，失败与排除原因都要如实记录，不粉饰 */
export function renderReport(entries, stats = {}) {
  const lines = [];
  lines.push('# TVBox 源站测速报告');
  lines.push('');
  lines.push(`生成时间：${new Date().toISOString()}`);
  lines.push('');
  lines.push('## 汇总');
  lines.push('');

  const rows = [
    ['探测目标', stats.total],
    ['存活', stats.alive],
    ['入榜', stats.selected],
    ['配置源数', stats.sources],
    ['站点总数', stats.sites],
    ['csp 提取成功', stats.cspResolved],
    ['热片单来源', stats.hotSource === 'douban' ? '豆瓣' : stats.hotSource === 'fallback' ? '降级（采集站）' : undefined],
    ['热片单', Array.isArray(stats.hotList) && stats.hotList.length ? stats.hotList.join('、') : undefined],
    ['深度探测站点', stats.deepProbed !== undefined && stats.deepPool !== undefined
      ? `${stats.deepProbed}（候选 ${stats.deepPool}，未探 ${stats.deepSkipped || 0}）`
      : stats.deepProbed],
    ['取到播放地址', stats.playFetched],
    ['播放达标（可测/达标）', stats.playMeasured !== undefined ? `${stats.playMeasured} / ${stats.playable}` : undefined],
    ['预估可入榜', stats.eligible],
    ['达标拆解', stats.eligibleFunnel
      ? `热片不匹配 ${stats.eligibleFunnel.hotDropped} / TTFB 超标 ${stats.eligibleFunnel.ttfbDropped} / 同域重复 ${stats.eligibleFunnel.dupDropped}（独立域名 ${stats.eligibleFunnel.uniqueDomains}）`
      : undefined],
    ['清晰度 ≥720p', stats.hdProbed],
    ['播放验证通过', stats.verified],
    ['未凑满 topN 缺口', stats.shortfall || undefined],
    ['多仓外部源', stats.subscriptionList
      ? `${stats.subscriptionList.count} 条（剔除 ${stats.subscriptionList.excluded}，来源 ${stats.subscriptionList.source}）`
      : undefined],
    ['硬淘汰', stats.eliminated === undefined
      ? undefined
      : stats.eliminatedUnprobed
        ? `${stats.eliminated}（其中 ${stats.eliminatedUnprobed} 个未参与播放验证）`
        : stats.eliminated],
  ];
  for (const [k, v] of rows) {
    if (v !== undefined) lines.push(`- ${k}：${v}`);
  }

  lines.push('');
  if (Array.isArray(stats.deepFail) && stats.deepFail.length) {
    lines.push('## 取流/播放失败原因');
    lines.push('');
    for (const [k, v] of stats.deepFail.slice(0, 8)) lines.push(`- ${k}：${v} 个`);
    lines.push('');
    lines.push('取流失败=接口给不出可直接播放的 m3u8（播放页/网页地址/无占位）；索引不可用=拿到了地址但索引拉不到、或返回的不是 m3u8（多为防盗链挡了索引）；播不出来=索引正常但分片下不动（防盗链/超时/源站慢）。三类在 FongMi 里都放不了。');
  }

  if (Array.isArray(stats.blockedHosts) && stats.blockedHosts.length) {
    lines.push('');
    lines.push('## 已屏蔽（filter.blockedHosts）');
    lines.push('');
    lines.push(`命中并剔除 ${stats.blockedCount || 0} 条，规则：${stats.blockedHosts.join('、')}`);
    lines.push('');
    lines.push('如确认误屏蔽，从 runtime.json 的 `filter.blockedHosts` 移除对应域名后重跑。');
  }

  const suspicious = Array.isArray(stats.suspicious) && stats.suspicious.length
    ? stats.suspicious
    : entries.filter((x) => x && Array.isArray(x.warnings) && x.warnings.length);
  if (suspicious.length) {
    lines.push('');
    lines.push('## ⚠ 可疑主机（只标不删，不参与过滤）');
    lines.push('');
    lines.push('以下站点页面检出混淆/挂马特征，仅作提示；如需硬屏蔽，把域名加进 `filter.blockedHosts`。');
    lines.push('');
    for (const x of suspicious) {
      lines.push(`- **${x.name || x.key}**（${x.domain || x.url || ''}）：${x.warnings.join('、')}`);
    }
  }

  lines.push('');
  lines.push('## 入榜站点');
  lines.push('');
  lines.push('| # | 站点 | 类型 | 源站 | HTTP | TTFB(ms) | 吞吐(Mbps) | 清晰度 | 播放 | 热片覆盖 | 领先度 | 时效 | 总分 |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');

  const num = (v, digits = 2) => (Number.isFinite(Number(v)) ? Number(v).toFixed(digits) : '未评估');
  const levelText = { excellent: '优秀', good: '良好', pass: '及格', fail: '不可播' };
  const clarityText = (h) => {
    const n = Number(h);
    if (!Number.isFinite(n) || n <= 0) return '未知';
    if (n >= 1080) return '1080p';
    if (n >= 720) return '720p';
    if (n >= 480) return '480p';
    return '<480p';
  };
  entries.forEach((x, i) => {
    const coverage = Number.isFinite(Number(x.coverage)) ? `${num(x.coverage)} (${x.hotHits ?? '-'}部)` : '未评估';
    lines.push(
      `| ${i + 1} | ${x.name} | ${x.type} | ${x.domain || ''} | ${x.status || 0} | ${x.ttfbMs ?? '-'} | ` +
      `${x.mbps !== undefined ? num(x.mbps) : '未评估'} | ${clarityText(x.height)} | ` +
      `${levelText[x.playLevel] || (x.playLevel || '未评估')} | ` +
      `${coverage} | ${num(x.leadScore)} | ${num(x.freshnessScore)} | ${x.score !== undefined ? num(x.score) : '未评估'} |`
    );
  });

  lines.push('', '## 本地化与蓝光源（固定 / 未测速）', '');
  const blueRows = [
    ['蓝光源来源', stats.blueSource === 'live' ? 'jsm.json 每日抓取' : stats.blueSource === 'fallback' ? '内置兜底常量' : undefined],
    ['蓝光源固定入榜', stats.bluePinned === true ? 'sites[1]（固定 / 未测速）' : stats.bluePinned === false ? `未入榜：${stats.bluePinReason || '未知'}` : undefined],
    ['蓝光源 jar md5', stats.blueJar],
    ['抓取/解析异常', stats.blueError],
    ['蓝光源告警', stats.blueWarn],
    ['豆瓣 jar', stats.featuredJar],
    ['豆瓣 jar 告警', stats.featuredJarWarn],
  ];
  for (const [k, v] of blueRows) {
    if (v) lines.push(`- **${k}**：${v}`);
  }
  if (!stats.blueSource && stats.featuredJar === undefined && !stats.featuredJarWarn) {
    lines.push('- 本轮未启用本地化与蓝光源');
  }

  return lines.join('\n') + '\n';
}

// ───────────────────────── S11 发布 ─────────────────────────

/**
 * 写本机发布目录（web 根目录）。目录不存在时自动创建。
 * @param {string} dir
 * @param {Record<string, string | Buffer>} files
 */
export async function publishLocal(dir, files) {
  if (!dir) throw new Error('本机发布目录未配置（publish.local.dir）');
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
}

const SFTP_TIMEOUT_MS = 60000;

/**
 * 用系统 sftp 命令上传。不引入 npm 包，VPS 装完系统就有 openssh-client。
 * 上传失败不抛错，返回 {ok:false, error} —— 由调用方决定是否影响退出码。
 *
 * @param {object} cfg publish.sftp
 * @param {Record<string, string | Buffer>} files
 * @param {{spawnImpl?: Function}} [opts]
 * @returns {Promise<{ok: boolean, skipped?: boolean, error?: string}>}
 */
export async function publishSftp(cfg, files, opts = {}) {
  const { spawnImpl = spawn } = opts;

  if (!cfg || !cfg.enabled) return { ok: true, skipped: true };
  if (!cfg.host || !cfg.user) {
    return { ok: false, error: 'SFTP 主机或用户名未配置' };
  }

  const port = String(cfg.port || 22);
  const remoteDir = String(cfg.remoteDir || '/');

  const args = [];
  if (cfg.auth === 'key' && cfg.keyPath) {
    try {
      chmodSync(cfg.keyPath, 0o600);
    } catch {
      /* 文件可能不存在或不在本机，交给 sftp 报错 */
    }
    args.push('-i', cfg.keyPath);
  }
  args.push('-P', port);
  args.push('-o', 'StrictHostKeyChecking=accept-new');
  args.push('-o', 'BatchMode=yes');
  args.push('-o', 'ConnectTimeout=15');
  args.push('-b', '-');
  args.push(`${cfg.user}@${cfg.host}`);

  // 先把产物落到临时目录，批处理里再 put 上去（sftp 的 put 只接受本地文件路径）
  const tmpDir = join(tmpdir(), `tvbox-pub-${process.pid}-${Date.now()}`);
  mkdirSync(tmpDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(tmpDir, name), content);
  }

  let script = `-mkdir ${remoteDir}\n`;
  script += `cd ${remoteDir}\n`;
  for (const name of Object.keys(files)) {
    script += `-rm ${name}\n`;
    script += `put "${join(tmpDir, name)}" ${name}\n`;
  }

  return new Promise((resolve) => {
    let stderr = '';
    let settled = false;
    const done = (r) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };

    let child;
    try {
      child = spawnImpl('sftp', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      return done({ ok: false, error: `无法启动 sftp: ${e.message}` });
    }

    if (child.stderr && child.stderr.on) {
      child.stderr.on('data', (d) => {
        stderr += String(d);
      });
    }

    const timer = setTimeout(() => {
      try {
        child.kill && child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      done({ ok: false, error: `SFTP 超时（${SFTP_TIMEOUT_MS}ms）` });
    }, SFTP_TIMEOUT_MS);

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) done({ ok: true });
      else done({ ok: false, error: `sftp 退出码 ${code}: ${stderr.trim().slice(0, 300)}` });
    });

    child.on('error', (e) => {
      clearTimeout(timer);
      done({ ok: false, error: `sftp 执行失败: ${e.message}` });
    });

    try {
      child.stdin.end(script);
    } catch {
      /* 进程可能已退出 */
    }
  });
}

const FTP_TIMEOUT_MS = 60000;

/**
 * 用系统 curl 上传到 FTP/FTPS 服务器（Serv-U 等面板主机常见）。
 * 凭据走 curl 的 -K -（stdin 配置），不进命令行、ps 里看不到。
 * 上传失败不抛错，返回 {ok:false, error} —— 由调用方决定是否影响退出码。
 *
 * @param {object} cfg publish.ftp {enabled,host,port,user,password,remoteDir,secure}
 * @param {Record<string, string | Buffer>} files
 * @param {{spawnImpl?: Function}} [opts]
 * @returns {Promise<{ok: boolean, skipped?: boolean, error?: string}>}
 */
export async function publishFtp(cfg, files, opts = {}) {
  const { spawnImpl = spawn } = opts;

  if (!cfg || !cfg.enabled) return { ok: true, skipped: true };
  if (!cfg.host || !cfg.user) {
    return { ok: false, error: 'FTP 主机或用户名未配置' };
  }

  const port = String(cfg.port || 21);
  const remoteDir = String(cfg.remoteDir || '/').replace(/\/+$/, '') || '/';

  // curl 配置文件语法：user = "u:p"，引号与反斜杠需转义
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const configText = [
    `user = "${esc(cfg.user)}:${esc(cfg.password || '')}"`,
    'ftp-create-dirs',
    'connect-timeout = 15',
    'max-time = 60',
    ...(cfg.secure !== false ? ['ssl-reqd'] : []),
    '',
  ].join('\n');

  // 产物落临时目录再逐个 -T 上传
  const tmpDir = join(tmpdir(), `tvbox-ftppub-${process.pid}-${Date.now()}`);
  mkdirSync(tmpDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(tmpDir, name), content);
  }

  const uploadOne = (name) =>
    new Promise((resolve) => {
      const url = `ftp://${cfg.host}:${port}${remoteDir === '/' ? '/' : remoteDir}/${name}`;
      const args = ['-sS', '-K', '-', '-T', join(tmpDir, name), url];

      let stderr = '';
      let settled = false;
      const done = (r) => {
        if (!settled) {
          settled = true;
          resolve(r);
        }
      };

      let child;
      try {
        child = spawnImpl('curl', args, { stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        return done({ ok: false, error: `无法启动 curl: ${e.message}` });
      }

      if (child.stderr && child.stderr.on) {
        child.stderr.on('data', (d) => {
          stderr += String(d);
        });
      }

      const timer = setTimeout(() => {
        try {
          child.kill && child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
        done({ ok: false, error: `FTP 上传超时（${FTP_TIMEOUT_MS}ms）: ${name}` });
      }, FTP_TIMEOUT_MS);

      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) done({ ok: true });
        else done({ ok: false, error: `curl 退出码 ${code}: ${stderr.trim().slice(0, 300)}` });
      });

      child.on('error', (e) => {
        clearTimeout(timer);
        done({ ok: false, error: `curl 执行失败: ${e.message}` });
      });

      try {
        child.stdin.end(configText);
      } catch {
        /* 进程可能已退出 */
      }
    });

  for (const name of Object.keys(files)) {
    const r = await uploadOne(name);
    if (!r.ok) return r;
  }
  return { ok: true };
}

/**
 * 按 runtime 发布到所有启用目标。
 * 本机目录失败才算整体失败；SFTP / FTP 失败只记录，不阻断。
 */
export async function publish(runtime, files, opts = {}) {
  const result = { local: null, sftp: null, ftp: null, ok: true };

  if (runtime?.publish?.local?.enabled) {
    try {
      await publishLocal(runtime.publish.local.dir, files);
      result.local = { ok: true };
    } catch (e) {
      result.local = { ok: false, error: e.message };
      result.ok = false;
    }
  }

  if (runtime?.publish?.sftp?.enabled) {
    result.sftp = await publishSftp(runtime.publish.sftp, files, opts);
  }

  if (runtime?.publish?.ftp?.enabled) {
    result.ftp = await publishFtp(runtime.publish.ftp, files, opts);
  }

  return result;
}

// ─────────────────── 主流程串联 ───────────────────

function runStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * 全流程：抓源 → 拉配置 → 规范化 → jar 检测 → csp 提取 → 测速 → 排序 → 发布。
 * 所有依赖可注入，便于测试。
 *
 * @param {object} runtime
 * @param {object} [deps]
 * @param {{dryRun?: boolean, verbose?: boolean}} [opts]
 * @returns {Promise<{exitCode: number, runDir: string, error?: string, stats: object}>}
 */
export async function runPipeline(runtime, deps = {}, opts = {}) {
  const { dryRun = false, verbose = false } = opts;
  const {
    fetchSourceList: doSources = fetchSourceList,
    fetchConfig: doFetchConfig = fetchConfig,
    collectSites: doCollect = collectSites,
    checkJars: doCheckJars = checkJars,
    resolveCspOrigins: doResolve = resolveCspOrigins,
    buildProbeTarget: doBuildTarget = buildProbeTarget,
    probeAll: doProbeAll = probeAll,
    fetchDoubanHot: doDouban = fetchDoubanHot,
    fetchPlayUrl: doFetchPlayUrl = fetchPlayUrl,
    probePlayback: doPlayback = probePlayback,
    playReferer: doSiteReferer = siteReferer,
    searchOne: doSearch = searchOne,
    scoreHotSearch: doScoreHot = scoreHotSearch,
    applyHardElimination: doEliminate = applyHardElimination,
    computeFinalScore: doFinalScore = computeFinalScore,
    rankAndSelect: doRank = rankAndSelect,
    buildConfig: doBuildConfig = buildConfig,
    renderReport: doRender = renderReport,
    publish: doPublish = publish,
    fetchBlueSource: doFetchBlue = fetchBlueSource,
    fetchBinaryAsset: doFetchBinary = fetchBinaryAsset,
    fetchSubscriptionList: doFetchSubscriptionList = fetchSubscriptionList,
    outDir = 'out',
    logger = console,
  } = deps;

  const stats = {};
  const step = (n, msg) => logger.log(`[${n}/9] ${msg}`);

  try {
    step(1, '抓取源列表…');
    const sources = await doSources(runtime);
    stats.sources = sources.length;
    if (!sources.length) {
      return { exitCode: 1, runDir: '', error: '源列表为空，停止（不用空配置覆盖线上）', stats };
    }

    step(2, `抓取 ${sources.length} 个配置源…`);
    const configs = [];
    const failures = [];
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(6, sources.length) }, async () => {
        while (cursor < sources.length) {
          const src = sources[cursor++];
          try {
            let config, via;
            if (src.config) {
              // LunaTV 等合成伪配置：fetchSourceList 已备好，跳过拉取（spec new-feeds §L4）
              config = src.config;
              via = 'inline';
            } else {
              ({ config, via } = await doFetchConfig(src.url, undefined, {
                retries: runtime.source?.retries ?? 0,
                lastGoodDir: runtime.source?.lastGoodDir || '',
              }));
            }

            // 多仓配置展开一层子源，失败只计入 failures（spec new-feeds §L3）
            const subs = expandWarehouse(config);
            if (subs) {
              let okN = 0;
              for (const s2 of subs) {
                try {
                  const r2 = await doFetchConfig(s2.url, undefined, {
                    retries: runtime.source?.retries ?? 0,
                    lastGoodDir: runtime.source?.lastGoodDir || '',
                  });
                  if (expandWarehouse(r2.config)) continue; // 只展开一层
                  configs.push({
                    url: s2.url,
                    name: `${src.name}/${s2.name}`,
                    config: r2.config,
                    seeded: src.seeded === true,
                  });
                  okN++;
                } catch (e2) {
                  failures.push(`${src.name}/${s2.name}: ${e2.message}`);
                }
              }
              stats.warehouseSubs = (stats.warehouseSubs || 0) + okN;
              if (verbose) logger.log(`      OK  ${src.name} 多仓展开 ${okN}/${subs.length}`);
              continue;
            }

            // seeded 必须透传：漏掉它，白名单种子源会在深探池里排到最后（线上实测恒为 0）
            configs.push({ url: src.url, name: src.name, config, seeded: src.seeded === true });
            if (via === 'cached') stats.cachedConfigs = (stats.cachedConfigs || 0) + 1;
            if (verbose) logger.log(`      OK  ${src.name} (${via})`);
          } catch (e) {
            failures.push(`${src.name}: ${e.message}`);
            if (verbose) logger.log(`      FAIL ${src.name}: ${e.message.slice(0, 80)}`);
          }
        }
      })
    );
    stats.configs = configs.length;
    stats.configFailures = failures.length;
    logger.log(`      成功 ${configs.length} / 失败 ${failures.length}`);
    if (!configs.length) {
      return { exitCode: 1, runDir: '', error: '所有配置源均解析失败', stats };
    }

    step(3, '规范化与去重…');
    const { sites, stats: collectStats } = doCollect(configs);
    stats.sites = sites.length;
    stats.skippedConfigs = collectStats.skippedConfigs;
    logger.log(`      站点 ${sites.length}（跳过配置 ${collectStats.skippedConfigs}）`);

    // A 类黑名单提前定义：jar 检测、ext 拉取、测速目标三处共用（2026-12-02 7moor 事件加固）
    const blockedHosts = Array.isArray(runtime?.filter?.blockedHosts) ? runtime.filter.blockedHosts : [];

    step(4, 'jar 可达性检测…');
    const allJarUrls = [...new Set(sites.map((s) => s.jar).filter(Boolean))];
    // 木马 spider 可能挂在被安全软件标记的域名上（如 7moor CDN），检测前先过黑名单
    const jarUrls = allJarUrls.filter((u) => !isBlocked(u, blockedHosts));
    stats.jarsBlocked = allJarUrls.length - jarUrls.length;
    const jarOk = await doCheckJars(jarUrls);
    const deadJarCount = [...jarOk.values()].filter((v) => !v).length;
    stats.jars = jarUrls.length;
    stats.deadJars = deadJarCount;
    logger.log(
      `      jar ${jarUrls.length} 个，不可达 ${deadJarCount} 个` +
        (stats.jarsBlocked ? `，黑名单拦掉 ${stats.jarsBlocked} 个` : '')
    );

    step(5, 'csp 源站提取…');
    const fetchJson = async (url) => {
      if (isBlocked(url, blockedHosts)) throw new Error('blocked host: ' + safeHost(url));
      const { config } = await doFetchConfig(url);
      return config;
    };
    const { resolved, stats: cspStats } = await doResolve(sites, fetchJson);
    Object.assign(stats, { csp: cspStats });
    logger.log(
      `      csp ${cspStats.cspTotal}，网盘A剔除 ${cspStats.panA}，提取成功 ${cspStats.resolvedCount}`
    );

    step(6, '构造探测目标并测速…');
    const byDomain = new Map();
    for (const entry of resolved.values()) {
      if (!byDomain.has(entry.domain)) byDomain.set(entry.domain, entry);
    }

    const targets = [];
    for (const [domain, v] of byDomain) {
      const t = doBuildTarget({ key: '', type: 3, api: 'csp_' }, new Map([['', v]]));
      targets.push({
        key: 'csp:' + domain,
        url: t.url,
        validate: t.kind === 'cms' ? 'cms' : 'size',
        kind: t.kind,
        pan: v.pan,
        domain,
      });
    }
    const siteByKey = new Map(sites.map((s) => [s.key, s]));
    for (const s of sites) {
      const t = doBuildTarget(s, null);
      if (!t || t.kind === 'csp') continue;
      targets.push({
        key: s.key,
        url: t.url,
        validate: t.kind === 'cms' ? 'cms' : 'size',
        kind: t.kind,
        pan: null,
        domain: safeHost(t.url),
      });
    }
    // A · 黑名单在测速前过滤，省掉无意义的请求（blockedHosts 已在 step 4 前定义）
    const beforeFilter = targets.length;
    const filteredTargets = targets.filter((t) => !isBlocked(t.url, blockedHosts));
    stats.blocked = beforeFilter - filteredTargets.length;
    stats.targets = filteredTargets.length;

    const probes = await doProbeAll(filteredTargets, {
      concurrency: runtime.probe.concurrency,
      timeoutMs: runtime.probe.timeoutMs,
      budgetMs: runtime.probe.budgetMs,
    });
    const okCount = probes.filter((p) => p.ok).length;
    stats.probed = probes.length;
    stats.alive = okCount;
    logger.log(`      探测 ${probes.length}，存活 ${okCount}（${((okCount / (probes.length || 1)) * 100).toFixed(1)}%）`);

    step(7, '汇总探测结果…');
    const entries = [];
    for (const p of probes) {
      const t = targets.find((x) => x.key === p.key);
      const src = siteByKey.get(p.key);
      entries.push({
        key: p.key,
        name: src ? src.name || src.key : p.key,
        domain: t ? t.domain : safeHost(p.url),
        type: src ? src.type : 3,
        // 探测目标的种类：cms=真 CMS 接口，script=js/json 脚本站，csp=只探到根路径
        // 深探取流只对 cms 有意义（脚本站永远产不出 m3u8）
        kind: t ? t.kind : '',
        api: src ? src.api : p.url,
        ext: src ? src.ext : '',
        jar: src ? src.jar : '',
        ttfbMs: p.ttfbMs,
        ok: p.ok,
        status: p.status,
        bytes: p.bytes,
        error: p.error,
        warnings: p.warnings || [],
        pan: t ? t.pan : null,
        seeded: src ? src.seeded === true : false,
        searchable: src ? src.searchable : undefined,
        quickSearch: src ? src.quickSearch : undefined,
      });
    }

    // 淘汰会把 entries 原地替换成入榜结果；报告里的可疑项要覆盖被淘汰的站，
    // 所以在这里留一份全量快照（块内赋值，块外读取）。
    let entriesAll = null;
    const playCfg = runtime.play || {};
    if (playCfg.enabled !== false) {
      step(7, '播放性与热片深度探测…');
      const topN = Number((runtime.output && runtime.output.topN) || 66);
      const hotN = Number(playCfg.hotListSize || 10);
      const minMbps = Number(playCfg.minMbps || 0.8);
      const siteConcurrency = Math.max(1, Number(playCfg.concurrency || 6));
      const requirePlayable = playCfg.requirePlayable !== false;
      const deepBudgetMs = Math.max(60000, Number(playCfg.deepBudgetMs || 900000));

      // 豆瓣热片单只拉一次，作为所有站的统一搜索词
      const hotResult = await doDouban({ timeoutMs: playCfg.searchTimeoutMs || 12000 });
      const hotList = buildHotList(hotResult.subjects || [], hotN);
      stats.hotSource = hotResult.ok && hotList.length ? 'douban' : 'fallback';
      stats.hotList = hotList.map((h) => h.title);
      logger.log(`      热片单 ${hotList.length} 部（${stats.hotSource}）`);

      // 只探 CMS 直连站。脚本站（api 是 .js/.json 配置）响应 20~100ms，比任何 CMS
      // 接口都快，按 TTFB 取前 N 会被它们占满，而它们永远产不出 m3u8。
      const pool = selectDeepPool(entries);
      const cfgN = Number(playCfg.deepProbeN || 0);
      // 显式配置的上限一律生效（不静默改写用户设定），只在不合理时告警
      const probeCap = cfgN > 0 ? Math.min(cfgN, pool.length) : pool.length;
      if (cfgN > 0 && cfgN < topN) {
        logger.warn(
          `      play.deepProbeN=${cfgN} 小于 topN=${topN}，最多只能探出 ${cfgN} 个候选，榜单可能填不满（建议设 0）`
        );
      }
      stats.deepPool = pool.length;
      stats.seedPool = pool.filter((x) => x.seeded === true).length;
      logger.log(
        `      深探候选 ${pool.length} 个 CMS 直连（种子源 ${stats.seedPool} 个优先，脚本站/网页站不参与取流）`
      );

      const searchRows = [];
      const probed = [];
      let played = 0;
      let playable = 0;
      let fetchOk = 0;
      let ffprobeOff = false; // 一次 ENOENT 后，本轮不再逐站 spawn
      const failReasons = new Map();
      const addReason = (k) => failReasons.set(k, (failReasons.get(k) || 0) + 1);
      // 早停要按「预估能入榜的站数」算，不能按「可播数」：入榜还要过热片覆盖、
      // 同域去重、TTFB 门槛，只数可播会在达标 66 时停下，实际只发得出三四十个。
      const needHot = hotList.length >= 5 && stats.hotSource === 'douban';
      const maxTtfb = Number((runtime.output && runtime.output.maxTtfbMs) || 8000);
      const eligibleDomains = new Set();
      let eligible = 0;
      const probeSiteDeep = async (e) => {
        let m3u8 = '';
        let siteOk = false;
        let hitCount = 0;
        try {
          // 端点回退 + 多线路挑完整 m3u8 + ids 兜底
          const got = await doFetchPlayUrl(e.api, {
            timeoutMs: playCfg.searchTimeoutMs || 10000,
            totalMs: playCfg.totalMs,
          });
          if (got.ok) {
            m3u8 = got.m3u8;
            e.playVod = got.vodName;
            e.playVia = got.via;
          } else {
            e.deepError = got.error || '取不到 m3u8';
            addReason(e.deepError);
          }
        } catch (err) {
          e.deepError = '取流异常';
          addReason(e.deepError);
        }
        if (m3u8) {
          fetchOk++;
          e.m3u8Url = m3u8; // 失败明细要靠它复现，只有汇总原因定位不到具体哪个站
        }
        if (m3u8) {
          try {
            const pb = await doPlayback(m3u8, {
              referer: doSiteReferer(e.api),
              timeoutMs: playCfg.playbackTimeoutMs || 8000,
              minMbps,
              ffprobe: ffprobeOff ? { ...(playCfg.ffprobe || {}), enabled: false } : playCfg.ffprobe,
            });
            e.mbps = pb.mbps;
            e.segOk = pb.segOk;
            e.segTotal = pb.segTotal;
            e.firstSegTtfbMs = pb.firstSegTtfbMs;
            e.certExpired = pb.certExpired;
            e.playLevel = pb.level;
            e.height = pb.height;
            e.resolution = pb.resolution;
            e.resolutionSource = pb.resolutionSource;
            if (pb.ffprobeMissing) {
              stats.ffprobeMissing = true;
              ffprobeOff = true;
            }
            if (pb.mbps > 0) played++;
            if (pb.ok === true) playable++;
            siteOk = pb.ok === true;
            // 漏斗诊断用：与 eligible 判定共用同一份事实，避免另写一套口径导致数字对不上
            e.playOk = siteOk;
            if (!(pb.mbps > 0)) {
              e.deepError = pb.error || '测不到吞吐';
              e.playErrorKind = pb.errorKind || 'segment';
              // 索引拿不到和分片下不动是两回事：前者是取流环节不可用（含「200 但返回网页」），
              // 混进「播不出来」会让人误判成源站限速/防盗链，白改错地方。
              addReason(
                e.playErrorKind === 'index'
                  ? `索引不可用：${String(e.deepError).slice(0, 22)}`
                  : `播不出来：${String(e.deepError).slice(0, 22)}`
              );
            } else if (!pb.ok) {
              // 有吞吐但没达标：分片没下全 or 吞吐低于门槛，分开记才能解释「可测-达标」的差额
              addReason(Number(pb.segOk) < Number(pb.segTotal) ? '分片不全' : '吞吐不足');
            }
          } catch {
            e.deepError = e.deepError || '播放测速异常';
            addReason('播放测速异常');
          }
        }

        // 热片覆盖只对「真能取到流」的站有意义：未取到流的站进不了榜，
        // 还给它打 10 次搜索纯属浪费（40 站就是 400 个白跑的请求）
        if (m3u8) {
          const searches = new Array(hotList.length);
          let si = 0;
          await Promise.all(
            Array.from({ length: Math.min(3, hotList.length || 1) }, async () => {
              while (si < hotList.length) {
                const k = si++;
                const h = hotList[k];
                try {
                  searches[k] = await doSearch(e.api, h.title, { timeoutMs: playCfg.searchTimeoutMs || 10000 });
                } catch {
                  searches[k] = { title: h.title, hit: false, time: '', ep: null, ongoing: true, error: 'search failed' };
                }
              }
            })
          );
          const done = searches.filter(Boolean);
          searchRows.push({ key: e.key, searches: done });
          hitCount = done.filter((s) => s.hit).length;
          // playable-fallback：搜索答了且给了片单，只是片名对不上豆瓣完整片名——
          // 站点内容活着，FongMi 里也放得了，不能按「覆盖 0」判死。
          // 整页空列表时再用短词问一次（部分 CMS 搜不了长片名），任一有结果即算活着。
          const validCount = done.filter((s) => !s.error).length;
          e.contentAlive = done.some((s) => !s.error && s.hasResults === true);
          if (needHot && hitCount === 0 && validCount > 0 && !e.contentAlive) {
            const kws = Array.isArray(playCfg.hotProbeKeywords) && playCfg.hotProbeKeywords.length
              ? playCfg.hotProbeKeywords.slice(0, 3)
              : ['斗罗', '仙逆'];
            await Promise.all(kws.map(async (kw) => {
              try {
                const r = await doSearch(e.api, String(kw), { timeoutMs: playCfg.searchTimeoutMs || 10000 });
                if (r && !r.error && r.hasResults === true) e.contentAlive = true;
              } catch {
                /* 短词探活失败不影响主流程 */
              }
            }));
          }
        }
        // 漏斗诊断用：hitCount 是本地变量，出作用域后拿不到，落到 e 上供拆解函数复用
        e.hitCount = hitCount;
        // 入榜预估：故意比 applyHardElimination 的「mbps>0」更严（要求 pb.ok 达标），
        // 宁可多探几个也不会少发；同域只算一个，与 rankAndSelect 的去重口径一致。
        if (siteOk && (!needHot || hitCount > 0 || e.contentAlive === true) && Number(e.ttfbMs) <= maxTtfb) {
          const d = e.domain || '';
          if (d && !eligibleDomains.has(d)) {
            eligibleDomains.add(d);
            eligible++;
          }
        }
        probed.push(e);
      };

      // 按 TTFB 顺序往外探，预估入榜数够了 topN 或时间预算用尽就收工
      const startedAt = Date.now();
      const enough = () => eligible >= topN;
      const outOfTime = () => Date.now() - startedAt > deepBudgetMs;
      let cursor = 0;
      const workers = Array.from({ length: Math.min(siteConcurrency, Math.max(probeCap, 1)) }, () =>
        (async () => {
          let i = cursor++;
          while (i < probeCap) {
            if (enough() || outOfTime()) return;
            await probeSiteDeep(pool[i]);
            i = cursor++;
          }
        })()
      );
      await Promise.all(workers);
      // 只有「池子没探完就停」才算提前收工；全池探完时不该报提早停
      const stoppedEarly = probed.length < probeCap;
      stats.deepStopped = stoppedEarly && enough() ? 'enough' : stoppedEarly && outOfTime() ? 'budget' : '';

      const hotScores = doScoreHot(searchRows, { nowMs: Date.now(), total: Math.max(hotList.length, 1) });
      for (const e of probed) {
        const hs = hotScores.get(e.key);
        if (hs) {
          e.coverage = hs.coverage;
          e.leadScore = hs.leadScore;
          e.freshnessScore = hs.freshnessScore;
          e.hotHits = hs.hits;
          e.validSearches = hs.validSearches;
        }
      }
      stats.deepProbed = probed.length;
      stats.deepSkipped = Math.max(0, pool.length - probed.length);
      stats.playFetched = fetchOk;
      stats.playMeasured = played;
      stats.playable = playable;
      stats.hdProbed = probed.filter((e) => Number(e.height) >= 720).length;
      stats.eligible = eligible;
      stats.deepFail = [...failReasons].sort((a, b) => b[1] - a[1]);
      const stopNote =
        stats.deepStopped === 'enough'
          ? `（预估入榜已够 ${topN}，提前收工）`
          : stats.deepStopped === 'budget'
            ? '（深探时间预算用尽）'
            : '';
      logger.log(
        `      深度探测 ${probed.length}/${pool.length}，取到流 ${fetchOk}，播放可测 ${played}，达标 ${playable}，预估入榜 ${eligible}，≥720p ${stats.hdProbed}${stopNote}`
      );
      // 达标到入榜差几十个时必须能一眼看出死在哪关，否则每轮都在猜「是不是同域去重」
      const funnel = explainEligibleFunnel(probed, { needHot, maxTtfb });
      stats.eligibleFunnel = funnel;
      logger.log(
        `      达标拆解 ${funnel.playable} 个：热片不匹配 ${funnel.hotDropped}，TTFB 超标 ${funnel.ttfbDropped}，同域重复 ${funnel.dupDropped}，独立域名 ${funnel.uniqueDomains} → 入榜 ${funnel.eligible}`
      );
      if (stats.deepFail.length) {
        logger.log(
          '      取流失败原因：' +
            stats.deepFail.slice(0, 4).map(([k, v]) => `${k} ${v} 个`).join('，')
        );
      }

      // 硬淘汰 + 综合评分：没有播放证据的不进榜（宁缺毋滥）
      // 热片样本太少时（豆瓣只返回几部）不拿它当淘汰依据，否则误杀大量能播的站
      const hotEnough = hotList.length >= 5 && stats.hotSource === 'douban';
      entriesAll = entries.slice();
      const panDropped = entries.filter((x) => x && x.pan === 'B').length;
      const eliminated = doEliminate(entries, {
        minMbps,
        requireHot: hotEnough,
        requirePlayable,
      });
      if (panDropped) logger.log(`      丢弃网盘/磁力 ${panDropped} 个（不进榜、不单列）`);
      // 漏斗：可播 61 个只入榜 18 个时，必须能说出中间的差额花在哪
      // （热片覆盖 0 / 搜索接口不可用 / 同域去重 / TTFB 超限），否则只能靠猜。
      if (hotEnough) {
        const verifiedList = entries.filter((x) => x && Number(x.mbps) > 0);
        const noSearch = verifiedList.filter((x) => Number(x.validSearches) === 0).length;
        const zeroCov = verifiedList.filter(
          (x) => Number(x.validSearches) > 0 && Number(x.coverage) === 0
        );
        const fallback = zeroCov.filter((x) => x.contentAlive === true).length;
        stats.playableFallback = fallback;
        logger.log(
          `      热片覆盖：可播 ${verifiedList.length} 个里，搜不到任何热片 ${zeroCov.length} 个` +
            (fallback ? `，其中 ${fallback} 个搜索有片单但片名不匹配（按可播放行）` : '') +
            (noSearch ? `，搜索接口不可用 ${noSearch} 个（不参与淘汰）` : '')
        );
      }
      stats.eliminated = entries.length - eliminated.length;
      // 「硬淘汰」里绝大多数是从没进过深探池的站（既没 mbps 也没 deepError），
      // 不拆出来会被读成「几千个站测速都不及格」。单列一个「未参与验证」的计数。
      // 按稳定 key 判断存活，不用对象引用：applyHardElimination 是可注入点，
      // 万一实现返回克隆对象，引用比较会把「存活」全判成「被淘汰」。
      const keptKeys = new Set(eliminated.filter(Boolean).map((x) => x.key));
      stats.eliminatedUnprobed = entries.filter(
        (x) => x && !keptKeys.has(x.key) && !(Number(x.mbps) > 0) && !x.deepError
      ).length;
      for (const e of eliminated) {
        e.score = doFinalScore(e);
        e.verified = Number(e.mbps) > 0;
      }
      stats.verified = eliminated.filter((e) => e.verified).length;
      // 用新数组替换，不能原地清空——注入的淘汰函数可能返回同一引用
      entries.splice(0, entries.length, ...eliminated);
      stats.useScore = true;
      stats.requirePlayable = requirePlayable;
    }

    step(8, '排序归并…');
    const { main, blocked: rankBlocked } = doRank(entries, {
      topN: runtime.output.topN,
      maxTtfbMs: runtime.output.maxTtfbMs,
      useScore: stats.useScore === true,
      blockedHosts,
      requirePlayable: stats.requirePlayable === true,
    });
    if (rankBlocked && rankBlocked.length) stats.rankBlocked = rankBlocked.length;
    stats.selected = main.length;
    if (stats.requirePlayable && main.length < Number(runtime.output.topN)) {
      stats.shortfall = Number(runtime.output.topN) - main.length;
      logger.warn(`      验证通过只有 ${main.length} 个，未凑满 ${runtime.output.topN}（不补位）`);
    }
    logger.log(`      主榜 ${main.length}`);

    step(9, '组装、写入与发布…');
    // 全局 spider 一个字不动：pickSpider 原逻辑保留，蓝光只挂自己的 site.jar
    const spider = pickSpider(sites);
    const config = doBuildConfig(main, spider);

    // 蓝光源：每天抓 jsm.json；抓不到用兜底常量。先抓并本地化 jar，
    // 让豆瓣 sites[0] 能动态复用同一份 spider.jar（A+）；插入 sites[1] 放到 appendFeatured 之后。
    const blueCfg = runtime && runtime.source && runtime.source.githubBlue;
    let blueResult = null;
    let blueAsset = null;
    let blueJarDecl = '';
    let blueJarLocal = '';
    if (blueCfg && blueCfg.enabled !== false) {
      blueResult = await doFetchBlue(blueCfg.url, blueCfg.api);
      const spiderLocal = await localizeSpider(blueResult.spider, blueCfg.url, doFetchBinary, runtime.asset);
      blueAsset = spiderLocal.asset;
      blueJarDecl = spiderLocal.jar || '';
      blueJarLocal = spiderLocal.asset && spiderLocal.asset.buffer ? spiderLocal.jar : '';
      stats.blueSource = blueResult.source;
      stats.blueJar = spiderLocal.jar ? spiderLocal.md5 : 'remote';
      if (blueResult.error) stats.blueError = blueResult.error;
      if (spiderLocal.warn) stats.blueWarn = spiderLocal.warn;
    }

    // 豆瓣 jar 本地化必须在 appendFeatured 之前——后者直接读 featured.jar 写进 sites[0]。
    // 蓝光源 jar 本地化成功时直接复用，和潇洒同一套插件来源；否则回退独立 pandaQ jar。
    const featureJar = blueJarLocal
      ? { jar: blueJarLocal, asset: null, warn: '', local: true, reused: true }
      : (runtime && runtime.featured && runtime.featured.enabled !== false
        && String(runtime.featured.api || '') === 'csp_Douban'
        ? await localizeFeaturedJar(runtime.featured, doFetchBinary, runtime.asset)
        : { jar: '', asset: null, warn: '' });
    const featuredCfg = featureJar.jar
      ? { ...(runtime.featured || {}), jar: featureJar.jar }
      : runtime.featured;
    stats.featuredJar = featureJar.reused ? '复用蓝光源 spider.jar' : (featureJar.local ? '本地化' : '远程');
    if (featureJar.warn) {
      stats.featuredJarWarn = featureJar.warn;
      logger.warn(`      ${featureJar.warn}`);
    }
    const feat = appendFeatured(config.sites, featuredCfg, blockedHosts);
    if (feat.added) {
      config.sites = feat.sites;
      stats.featured = config.sites[0].name;
      logger.log(`      置顶豆瓣首页站：${stats.featured}（sites[0]，FongMi 默认首页）`);
    } else if (feat.reason && feat.reason !== 'disabled') {
      logger.warn(`      豆瓣站未追加：${feat.reason}`);
    }

    if (blueResult) {
      const pinned = { ...blueResult.site, jar: blueJarDecl || blueResult.site.jar };
      const pinnedRes = insertPinnedSite(config.sites, pinned);
      if (pinnedRes.added) {
        config.sites = pinnedRes.sites;
        stats.bluePinned = true;
        logger.log(`      蓝光源固定入榜：${pinned.name}（sites[1]，固定/未测速，来源 ${blueResult.source}）`);
      } else {
        stats.bluePinned = false;
        stats.bluePinReason = pinnedRes.reason;
        logger.warn(`      蓝光源未入榜：${pinnedRes.reason}`);
      }
      if (stats.blueWarn) logger.warn(`      ${stats.blueWarn}`);
    }
    // 多仓外部源：抓 123.txt → 剔除指定项 → 外挂到 mrbone.json。
    // 失败只告警并降级为空数组，不阻断主流程（与蓝光源同策略）。
    const subCfg = runtime.source && runtime.source.subscriptionList;
    let subscription = {
      urls: [],
      source: subCfg && subCfg.enabled === false ? 'disabled' : 'fallback',
      excluded: 0,
    };
    if (subCfg && subCfg.enabled !== false) {
      subscription = await doFetchSubscriptionList(subCfg.url, subCfg.excludeNames, {
        retries: runtime.source && runtime.source.retries,
        lastGoodDir: runtime.source && runtime.source.lastGoodDir,
      });
      if (subscription.error) {
        logger.warn(`      外部源清单抓取失败，mrbone 仅含我们的仓：${subscription.error}`);
      } else {
        logger.log(`      多仓外部源：${subscription.urls.length} 条（剔除 ${subscription.excluded}，来源 ${subscription.source}）`);
      }
    }
    stats.subscriptionList = {
      count: subscription.urls.length,
      source: subscription.source,
      excluded: subscription.excluded,
    };
    const mrbone = buildMrbone(
      runtime.publish && runtime.publish.publicBaseUrl,
      (runtime.output && runtime.output.configName) || 'Mr.Bone',
      subscription.urls
    );
    if (mrbone) {
      const subUrl = mrbone.urls[0].url.replace(/\/config\.json$/, '/mrbone.json');
      logger.log(`      多仓订阅地址：${subUrl}${dryRun ? '（dry-run 未发布）' : ''}`);
    }
    stats.blockedHosts = blockedHosts;
    stats.blockedCount = (stats.blocked || 0) + (stats.rankBlocked || 0);
    // 可疑项从淘汰前的全量快照收集，避免被淘汰的站消失在报告里
    stats.suspicious = (entriesAll || entries)
      .filter((x) => x && Array.isArray(x.warnings) && x.warnings.length)
      .map((x) => ({ name: x.name, domain: x.domain, warnings: x.warnings }));
    const report = doRender(main, stats);
    const sourcesTxt = sources.map((s) => `${s.name}\t${s.url}`).join('\n') + '\n';

    if (dryRun) {
      logger.log('      --dry-run：不写产物、不发布');
      if (!main.length) {
        logger.error('      主榜为空：本轮即使真跑也不会发布（线上 config.json 保持不变）');
        return { exitCode: 1, runDir: '', error: '主榜为空', stats };
      }
      return { exitCode: 0, runDir: '', stats };
    }

    // 空榜保护：宁可不发，也不能用「只有豆瓣首页」的配置覆盖线上正常的一批站。
    // 一次网络抖动打空播放验证就会走到这里，而覆盖是不可逆的。
    if (!main.length) {
      logger.error('      主榜为空：本轮不写产物、不发布，线上 config.json 保持不变');
      return { exitCode: 1, runDir: '', error: '主榜为空，已中止发布', stats };
    }

    const runDir = join(outDir, runStamp());
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'config.json'), JSON.stringify(config, null, 2));
    writeFileSync(join(runDir, 'report.md'), report);
    writeFileSync(join(runDir, 'sources.txt'), sourcesTxt);
    for (const asset of [featureJar.asset, blueAsset]) {
      if (asset && asset.buffer) writeFileSync(join(runDir, asset.name), asset.buffer);
    }

    // 播放失败明细：汇总原因只说「HTTP 444 有 13 个」，说不出是哪 13 个、在哪个 CDN 上。
    // 落到文件里，下一轮可以直接复制 URL 用 curl 复现，不用再猜。
    const playFails = entries
      .filter((x) => x && x.m3u8Url && !(Number(x.mbps) > 0))
      .map((x) => {
        let host = '';
        try {
          host = new URL(x.m3u8Url).host;
        } catch {
          host = '';
        }
        return [x.key || '', host, (x.playErrorKind || 'segment'), String(x.deepError || '').slice(0, 80)].join('\t');
      });
    if (playFails.length) {
      writeFileSync(
        join(runDir, 'play-fails.txt'),
        ['# key\thost\tkind\terror', ...playFails].join('\n') + '\n'
      );
    }

    // LunaTV 订阅导出：只含通过探测的 CMS 站（spec new-feeds §L6）
    const lunaExport = toLunaApiSite(main);
    stats.lunaSites = Object.keys(lunaExport.api_site).length;
    // MoonTV/LunaTV 的订阅地址要 .txt（JSON 的 Base58 编码），.json 明文留作对照
    const lunaJson = JSON.stringify(lunaExport, null, 2) + '\n';
    const lunaTxt = encodeBase58(Buffer.from(lunaJson, 'utf8'));
    writeFileSync(join(runDir, 'luna.json'), lunaJson);
    writeFileSync(join(runDir, 'luna.txt'), lunaTxt);

    const mrboneJson = mrbone ? JSON.stringify(mrbone, null, 2) : '';
    if (mrboneJson) writeFileSync(join(runDir, 'mrbone.json'), mrboneJson);

    try {
      const latest = join(outDir, 'latest');
      if (existsSync(latest)) unlinkSync(latest);
      symlinkSync(runDir, latest, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      writeFileSync(join(outDir, 'latest.txt'), runDir);
    }

    const pub = await doPublish(runtime, {
      'config.json': JSON.stringify(config, null, 2),
      'luna.json': lunaJson,
      'luna.txt': lunaTxt,
      'report.md': report,
      ...(mrboneJson ? { 'mrbone.json': mrboneJson } : {}),
      ...(featureJar.asset && featureJar.asset.buffer
        ? { [featureJar.asset.name]: featureJar.asset.buffer } : {}),
      ...(blueAsset && blueAsset.buffer ? { [blueAsset.name]: blueAsset.buffer } : {}),
    });
    if (pub.local && pub.local.ok === false) {
      logger.error(`      本机发布失败：${pub.local.error}`);
    }
    if (pub.sftp && pub.sftp.ok === false) {
      logger.warn(`      SFTP 发布失败（不影响本机）：${pub.sftp.error}`);
    }
    logger.log(`      完成，产物目录 ${runDir}`);

    return { exitCode: pub.ok === false ? 1 : 0, runDir, stats };
  } catch (e) {
    return { exitCode: 1, runDir: '', error: String((e && e.message) || e), stats };
  }
}

export function safeHost(url) {
  try {
    // 去 www：www.a.com 与 a.com 是同一家站，去重与导出都按裸主域算
    return new URL(url).host.toLowerCase().replace(/^www\./i, '');
  } catch {
    return '';
  }
}

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** 标准 Bitcoin Base58 编码（MoonTV/LunaTV 的 .txt 订阅格式就是把 JSON 字节编码成它） */
export function encodeBase58(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || '');
  if (!buf.length) return '';
  let zeros = 0;
  while (zeros < buf.length && buf[zeros] === 0) zeros++;
  let num = BigInt('0x' + buf.toString('hex'));
  let out = '';
  while (num > 0n) {
    out = BASE58_ALPHABET[Number(num % 58n)] + out;
    num /= 58n;
  }
  return '1'.repeat(zeros) + out;
}

/** 全局 spider 取出现次数最多的那个 jar，覆盖最广 */
function pickSpider(sites) {
  const count = new Map();
  for (const s of sites) {
    if (!s.jar) continue;
    count.set(s.jar, (count.get(s.jar) || 0) + 1);
  }
  let best = '';
  let max = 0;
  for (const [jar, n] of count) {
    if (n > max) {
      max = n;
      best = jar;
    }
  }
  return best;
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

  const dryRun = argv.includes('--dry-run');
  const verbose = argv.includes('--verbose');
  const ci = argv.indexOf('--config');
  const cfgPath = ci >= 0 ? argv[ci + 1] : undefined;

  const runtime = loadRuntime(cfgPath || '/opt/tvbox/runtime.json');
  console.log(`tvbox-src v${VERSION}${dryRun ? ' [dry-run]' : ''}`);

  const r = await runPipeline(runtime, {}, { dryRun, verbose });
  if (r.error) console.error('失败: ' + r.error);
  return r.exitCode;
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
