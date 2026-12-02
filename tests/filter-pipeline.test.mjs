import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPipeline, DEFAULTS, rankAndSelect } from '../daily.mjs';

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
    fetchDetail: async () => ({ ok: false, list: [] }),
    probePlayback: async () => ({ ok: false, mbps: 0, segOk: 0, segTotal: 0, firstSegTtfbMs: 0, level: 'fail' }),
    searchOne: async () => ({ hit: false, time: '', ep: null, ongoing: true }),
    scoreHotSearch: () => new Map(),
    applyHardElimination: (xs) => xs,
    computeFinalScore: () => 10,
    publish: async () => ({ ok: true, local: { ok: true }, sftp: null }),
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

test('DEFAULTS.filter 默认空黑名单且 suspiciousWarnOnly=true', () => {
  assert.deepEqual(DEFAULTS.filter.blockedHosts, []);
  assert.equal(DEFAULTS.filter.suspiciousWarnOnly, true);
});
