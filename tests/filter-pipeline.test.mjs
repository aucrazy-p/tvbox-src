import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPipeline, DEFAULTS, rankAndSelect, resolveCspOrigins, matchHost, BLUE_SITE_FALLBACK } from '../daily.mjs';

function deps(over = {}) {
  return {
    fetchSourceList: async () => [{ name: 'S1', url: 'https://s1.com/c.json' }],
    fetchConfig: async () => ({
      config: { spider: 'https://s1.com/spider.jar', sites: [
        { key: 'A', name: 'A站', type: 0, api: 'https://blocked.com/api' },
        { key: 'B', name: 'B站', type: 0, api: 'https://safe.com/api' },
      ] },
      via: 'raw',
    }),
    checkJars: async (urls) => new Map(urls.map((u) => [u, true])),
    resolveCspOrigins: async () => ({ resolved: new Map(), stats: {} }),
    probeAll: (items) => items.map((it) => ({
      key: it.key, url: it.url, ok: true, status: 200, ttfbMs: 100, bytes: 4096, error: '',
    })),
    fetchDoubanHot: async () => ({ ok: false, subjects: [] }),
    // 深探走 fetchPlayUrl；这里给失败桩，避免单测打真实网络
    fetchPlayUrl: async () => ({ ok: false, m3u8: '', vodName: '', vodId: '', via: '', error: 'stub' }),
    probePlayback: async () => ({ ok: false, mbps: 0, segOk: 0, segTotal: 0, firstSegTtfbMs: 0, level: 'fail' }),
    searchOne: async () => ({ hit: false, time: '', ep: null, ongoing: true }),
    scoreHotSearch: () => new Map(),
    applyHardElimination: (xs) => xs,
    computeFinalScore: () => 10,
    publish: async () => ({ ok: true, local: { ok: true }, sftp: null }),
    fetchBlueSource: async () => ({ site: structuredClone(BLUE_SITE_FALLBACK), spider: '', source: 'fallback' }),
    fetchSubscriptionList: async () => ({ urls: [], source: 'fallback', excluded: 0 }),
    fetchBinaryAsset: async () => ({ ok: false, error: 'stub' }),
    logger: { log() {}, warn() {}, error() {} },
    outDir: mkdtempSync(join(tmpdir(), 'tv-filter-')),
    ...over,
  };
}

test('blockedHosts 在测速前过滤，被屏蔽站不进 targets', async () => {
  const rt = structuredClone(DEFAULTS);
  rt.filter = { blockedHosts: ['blocked.com'], suspiciousWarnOnly: true };
  let seen = [];
  const r = await runPipeline(rt, deps({
    probeAll: (items) => { seen = items.map((x) => x.url); return deps().probeAll(items); },
    // 播放桩给成功值：本用例只验证 blockedHosts 过滤，不该被「主榜为空」保护影响
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: 'x', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.ok(!seen.some((u) => u.includes('blocked.com')), JSON.stringify(seen));
  assert.ok(seen.some((u) => u.includes('safe.com')));
  assert.ok(r.stats.blocked >= 1);
});

test('rankAndSelect 入口也过滤 blockedHosts（双保险）', () => {
  const entries = [
    { key: 'a', ok: true, ttfbMs: 100, domain: 'blocked.com', api: 'https://blocked.com/api' },
    { key: 'b', ok: true, ttfbMs: 200, domain: 'safe.com', api: 'https://safe.com/api' },
  ];
  const { main, blocked } = rankAndSelect(entries, { topN: 10, blockedHosts: ['blocked.com'] });
  assert.equal(main.length, 1);
  assert.equal(main[0].key, 'b');
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].key, 'a');
});

test('DEFAULTS.filter 默认黑名单含 7moor 木马域名，suspiciousWarnOnly=true', () => {
  assert.equal(DEFAULTS.filter.suspiciousWarnOnly, true);
  assert.ok(
    DEFAULTS.filter.blockedHosts.some((p) => matchHost('fs-im-kefu.7moor-fs1.com', p)),
    '应匹配 fs-im-kefu.7moor-fs1.com'
  );
  assert.ok(
    DEFAULTS.filter.blockedHosts.some((p) => matchHost('www.7moor.com', p)),
    '应匹配 www.7moor.com'
  );
  // 正常影视源域不受影响
  assert.ok(!DEFAULTS.filter.blockedHosts.some((p) => matchHost('caiji.dbzy5.com', p)));
});

test('ext 拉取与 jar 检测都过 blockedHosts（2026-12-02 7moor 事件加固）', async () => {
  const rt = structuredClone(DEFAULTS);
  rt.filter = { blockedHosts: ['evil.com'], suspiciousWarnOnly: true };
  const fetchUrls = [];
  const jarUrls = [];
  const r = await runPipeline(rt, deps({
    fetchConfig: async (url) => {
      fetchUrls.push(url);
      if (url.includes('evil.com')) throw new Error('MUST NOT FETCH ' + url);
      return {
        config: {
          spider: 'https://s1.com/spider.jar',
          sites: [
            { key: 'A', name: 'A站', type: 0, api: 'https://safe.com/api' },
            { key: 'C', name: 'C站', type: 3, api: 'csp_Foo', ext: 'https://evil.com/ext.json' },
            { key: 'D', name: 'D站', type: 0, api: 'https://safe2.com/api', jar: 'https://evil.com/spider.jar' },
          ],
        },
        via: 'raw',
      };
    },
    checkJars: async (urls) => {
      jarUrls.push(...urls);
      if (urls.some((u) => u.includes('evil.com'))) throw new Error('MUST NOT CHECK JAR ' + urls.join(','));
      return new Map(urls.map((u) => [u, true]));
    },
    resolveCspOrigins, // 用真实现，验证 fetchJson 守卫
    // 播放桩给成功值：本用例只验证 evil.com 不被拉取，不该被「主榜为空」保护影响
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: 'x', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.ok(
    !fetchUrls.some((u) => u.includes('evil.com')),
    'evil.com 不应被实际拉取，实际: ' + JSON.stringify(fetchUrls)
  );
  assert.ok(
    !jarUrls.some((u) => u.includes('evil.com')),
    'evil.com jar 不应被实际检测，实际: ' + JSON.stringify(jarUrls)
  );
  assert.ok(r.stats.jarsBlocked >= 1, '应记录被黑名单拦掉的 jar 数');
  assert.ok(fetchUrls.some((u) => u.includes('s1.com')), '主配置照常拉取');
});
