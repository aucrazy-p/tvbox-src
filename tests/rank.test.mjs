import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankAndSelect, buildConfig, renderReport } from '../daily.mjs';

const e = (over) => ({
  key: 'k',
  name: 'K',
  domain: 'k.com',
  type: 0,
  api: 'https://k.com/api',
  ttfbMs: 100,
  ok: true,
  pan: null,
  ...over,
});

test('同域名只留最快一条', () => {
  const out = rankAndSelect(
    [e({ key: 'a', domain: 'x.com', ttfbMs: 500 }), e({ key: 'b', domain: 'x.com', ttfbMs: 200 })],
    { topN: 66, maxTtfbMs: 8000 }
  );
  assert.equal(out.main.length, 1);
  assert.equal(out.main[0].key, 'b');
});

test('失败条目降级排尾并标注，不剔除', () => {
  const out = rankAndSelect(
    [e({ key: 'a', domain: 'a.com', ttfbMs: 100 }), e({ key: 'b', domain: 'b.com', ttfbMs: 0, ok: false })],
    { topN: 66, maxTtfbMs: 8000 }
  );
  assert.equal(out.main.length, 2);
  assert.match(out.main[1].name, /海外不可达/);
});

test('存活条目超过 maxTtfbMs 的剔除', () => {
  const out = rankAndSelect([e({ domain: 'a.com', ttfbMs: 9000 })], { topN: 66, maxTtfbMs: 8000 });
  assert.equal(out.main.length, 0);
});

test('B 类进单独分区，不进主榜', () => {
  const out = rankAndSelect(
    [e({ key: 'a', domain: 'a.com', pan: 'B' }), e({ key: 'c', domain: 'c.com' })],
    { topN: 66, maxTtfbMs: 8000 }
  );
  assert.deepEqual(out.main.map((x) => x.key), ['c']);
  assert.deepEqual(out.panB.map((x) => x.key), ['a']);
});

test('按 TTFB 升序，存活优先于失败', () => {
  const out = rankAndSelect(
    [
      e({ key: 'slow', domain: 's.com', ttfbMs: 900 }),
      e({ key: 'dead', domain: 'd.com', ok: false, ttfbMs: 0 }),
      e({ key: 'fast', domain: 'f.com', ttfbMs: 120 }),
    ],
    { topN: 66, maxTtfbMs: 8000 }
  );
  assert.deepEqual(out.main.map((x) => x.key), ['fast', 'slow', 'dead']);
});

test('超过 topN 时截断', () => {
  const many = Array.from({ length: 10 }, (_, i) => e({ key: 'k' + i, domain: `k${i}.com`, ttfbMs: i + 1 }));
  const out = rankAndSelect(many, { topN: 3, maxTtfbMs: 8000 });
  assert.equal(out.main.length, 3);
  assert.deepEqual(out.main.map((x) => x.key), ['k0', 'k1', 'k2']);
});

test('同输入产生同输出（排序稳定可复现）', () => {
  const input = [e({ key: 'b', domain: 'b.com', ttfbMs: 100 }), e({ key: 'a', domain: 'a.com', ttfbMs: 100 })];
  const a = rankAndSelect(input, { topN: 66, maxTtfbMs: 8000 }).main.map((x) => x.key);
  const b = rankAndSelect(input, { topN: 66, maxTtfbMs: 8000 }).main.map((x) => x.key);
  assert.deepEqual(a, b);
  assert.deepEqual(a, ['a', 'b']);
});

test('name 带上实测延迟', () => {
  const out = rankAndSelect([e({ name: '某站', ttfbMs: 1234 })], { topN: 66, maxTtfbMs: 8000 });
  assert.match(out.main[0].name, /1\.2s/);
});

test('buildConfig 产物结构符合 FongMi', () => {
  const cfg = buildConfig(
    [e({ key: 'a', name: 'A', type: 3, api: 'csp_XBPQ', ext: 'https://a.com/e.json', jar: 'https://a.com/s.jar' })],
    'https://a.com/s.jar'
  );
  assert.equal(cfg.spider, 'https://a.com/s.jar');
  assert.ok(Array.isArray(cfg.sites));
  assert.ok(Array.isArray(cfg.parses));
  assert.ok(Array.isArray(cfg.lives));
  assert.equal(cfg.sites[0].key, 'a');
});

test('buildConfig 每条 site 的 jar 与 ext 都是绝对 URL', () => {
  const cfg = buildConfig(
    [e({ key: 'a', type: 3, api: 'csp_XBPQ', ext: 'https://a.com/e.json', jar: 'https://a.com/s.jar' })],
    'https://a.com/s.jar'
  );
  for (const s of cfg.sites) {
    if (s.jar) assert.match(s.jar, /^https?:\/\//);
    if (s.ext && typeof s.ext === 'string') assert.match(s.ext, /^https?:\/\//);
  }
});

test('buildConfig 不把内部字段写进产物', () => {
  const cfg = buildConfig([e({ key: 'a', domain: 'a.com', ttfbMs: 100, sourceUrl: 'x', sourceName: 'y' })], '');
  const s = cfg.sites[0];
  assert.equal(s.sourceUrl, undefined);
  assert.equal(s.sourceName, undefined);
  assert.equal(s.domain, undefined);
  assert.equal(s.ttfbMs, undefined);
  assert.equal(s.jarUnusable, undefined);
});

test('renderReport 包含每个站点的实测数据与汇总', () => {
  const md = renderReport(
    [e({ key: 'a', name: 'A', domain: 'a.com', ttfbMs: 120 })],
    { total: 280, alive: 94, selected: 1 }
  );
  assert.match(md, /a\.com/);
  assert.match(md, /120/);
  assert.match(md, /94/);
});
