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

test('B 类（网盘/磁力）直接丢弃，不进主榜也不单列', () => {
  const out = rankAndSelect(
    [e({ key: 'a', domain: 'a.com', pan: 'B' }), e({ key: 'c', domain: 'c.com' })],
    { topN: 66, maxTtfbMs: 8000 }
  );
  assert.deepEqual(out.main.map((x) => x.key), ['c']);
  assert.equal(out.panB, undefined, '不再返回 panB 分区');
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

// ── T11: 报告含播放与热片列 ──────────────────────────────────

test('renderReport 表格含吞吐、播放档位、热片覆盖、领先度、时效、总分列', () => {
  const es = [{
    key: 'a', name: 'A站', type: 0, domain: 'a.com', status: 200, ttfbMs: 150,
    mbps: 3.2, playLevel: 'good', segOk: 3, segTotal: 3,
    coverage: 0.8, leadScore: 0.9, freshnessScore: 0.7, hotHits: 8, score: 82.5,
  }];
  const md = renderReport(es, { total: 100, alive: 50, selected: 1 });
  const header = md.split('\n').find((l) => l.startsWith('| #'));
  for (const col of ['吞吐', '播放', '热片', '领先', '时效', '总分']) {
    assert.ok(header.includes(col), '表头缺列: ' + col + ' | ' + header);
  }
  const row = md.split('\n').find((l) => l.includes('| 1 |'));
  assert.ok(row.includes('3.2'), '行内应有吞吐值');
  assert.ok(row.includes('82.5'), '行内应有总分');
});

test('renderReport 汇总含热片单、深度探测、播放达标、淘汰数', () => {
  const md = renderReport([], {
    hotSource: 'douban', hotList: ['剧1', '剧2'],
    deepProbed: 40, playMeasured: 7, playable: 4, eliminated: 5,
  });
  assert.match(md, /热片单/);
  assert.match(md, /豆瓣/);
  assert.match(md, /深度探测/);
  assert.match(md, /播放达标/);
  assert.match(md, /硬淘汰/);
  assert.ok(md.includes('剧1、剧2') || md.includes('剧1'));
});

test('renderReport 对无深度数据的条目显示未评估而非伪造 0 分', () => {
  const md = renderReport([{ key: 'x', name: 'X', type: 3, domain: 'x.com', status: 200, ttfbMs: 100 }], {});
  assert.match(md, /未评估|—/);
});

test('buildConfig 产物不含评分与播放内部字段', () => {
  const cfg = buildConfig([{
    key: 'a', name: 'A', type: 0, api: 'https://a.com/api', ext: '', jar: '',
    ttfbMs: 100, mbps: 3, score: 82, coverage: 0.8, leadScore: 0.9,
    freshnessScore: 0.7, segOk: 3, segTotal: 3, domain: 'a.com',
  }], 'https://s.com/spider.jar');
  const site = cfg.sites[0];
  for (const f of ['mbps', 'score', 'coverage', 'leadScore', 'freshnessScore', 'segOk', 'segTotal', 'domain', 'ttfbMs']) {
    assert.ok(!(f in site), '内部字段泄漏到 config: ' + f);
  }
  assert.equal(cfg.spider, 'https://s.com/spider.jar');
});

test('renderReport 含已屏蔽主机小节，列出被屏蔽项', () => {
  const md = renderReport([], {
    blockedHosts: ['dgpengcheng.com', '*.bad.com'],
    blockedCount: 3,
  });
  assert.match(md, /已屏蔽/);
  assert.match(md, /dgpengcheng\.com/);
  assert.match(md, /3/);
});

test('renderReport 含可疑主机小节，只提示不删除', () => {
  const md = renderReport([{ key: 'a', name: 'A', type: 3, domain: 'x.com', status: 200, ttfbMs: 100, warnings: ['suspicious: eval(atob('] }], {});
  assert.match(md, /可疑/);
  assert.match(md, /只标不删|不删除|仅提示/);
  assert.match(md, /eval\(atob/);
});

test('renderReport 汇总含深探候选/取到流，并单列取流失败原因', () => {
  const md = renderReport([], {
    total: 696, alive: 366, selected: 2,
    deepPool: 300, deepProbed: 300, deepSkipped: 0,
    playFetched: 40, playMeasured: 30, playable: 25,
    deepFail: [['未取到 m3u8', 180], ['接口不可达', 60], ['播不出来', 20]],
  });
  assert.match(md, /深度探测站点：300（候选 300，未探 0）/);
  assert.match(md, /取到播放地址：40/);
  assert.match(md, /## 取流\/播放失败原因/);
  assert.match(md, /未取到 m3u8：180 个/);
});
