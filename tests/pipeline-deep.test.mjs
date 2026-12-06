import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPipeline, DEFAULTS, BLUE_SITE_FALLBACK } from '../daily.mjs';

function baseDeps(over = {}) {
  const okProbe = (items) => items.map((it) => ({
    key: it.key, url: it.url, ok: true, status: 200, ttfbMs: 100, bytes: 4096, error: '',
  }));
  return {
    fetchSourceList: async () => [{ name: 'S1', url: 'https://s1.com/c.json' }],
    fetchConfig: async () => ({
      config: { spider: 'https://s1.com/spider.jar', sites: [{ key: 'A', name: 'A站', type: 0, api: 'https://a.com/api' }] },
      via: 'raw',
    }),
    checkJars: async (urls) => new Map(urls.map((u) => [u, true])),
    resolveCspOrigins: async () => ({ resolved: new Map(), stats: {} }),
    probeAll: okProbe,
    buildConfig: (entries) => ({ sites: entries.map((e) => ({ key: e.key, name: e.name, api: e.api })) }),
    publish: async () => ({ ok: true, local: { ok: true }, sftp: null }),
    fetchBlueSource: async () => ({ site: structuredClone(BLUE_SITE_FALLBACK), spider: '', source: 'fallback' }),
    fetchSubscriptionList: async () => ({ urls: [], source: 'fallback', excluded: 0 }),
    fetchBinaryAsset: async () => ({ ok: false, error: 'stub' }),
    logger: { log() {}, warn() {}, error() {} },
    outDir: mkdtempSync(join(tmpdir(), 'tv-deep-')),
    ...over,
  };
}

const douban = { ok: true, subjects: [
  { title: '热剧1', episodes_info: '更新至10集' },
  { title: '热剧2', episodes_info: '更新至20集' },
] };

test('接入深度探测后 stats 记录热片单、探测数、淘汰数', async () => {
  const r = await runPipeline(structuredClone(DEFAULTS), baseDeps({
    fetchDoubanHot: async () => douban,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good', certExpired: false }),
    searchOne: async (api, title) => ({ title, hit: true, time: '2026-12-02 10:00:00', ep: 10, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.equal(r.stats.hotSource, 'douban');
  assert.equal(r.stats.hotList.length, 2);
  assert.equal(r.stats.deepProbed, 1);
  assert.equal(r.stats.playMeasured, 1);
  assert.equal(r.stats.useScore, true);
});

test('吞吐低于门槛的站被硬淘汰，不入主榜', async () => {
  const r = await runPipeline(structuredClone(DEFAULTS), baseDeps({
    fetchDoubanHot: async () => douban,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: false, mbps: 0.3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'fail', certExpired: false }),
    searchOne: async (api, title) => ({ title, hit: true, time: '2026-12-02 10:00:00', ep: 10, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 1, '全部淘汰 → 主榜为空 → 按空榜保护退出 1');
  assert.ok(r.stats.eliminated >= 1, 'eliminated=' + r.stats.eliminated);
  assert.equal(r.stats.eliminatedUnprobed, 0, '深探过的站被淘汰，不算「未参与验证」');
});

test('未进深探池的脚本站在 requirePlayable 下被剔除，单独计入 eliminatedUnprobed', async () => {
  const r = await runPipeline(structuredClone(DEFAULTS), baseDeps({
    fetchConfig: async () => ({
      config: {
        spider: 'https://s1.com/spider.jar',
        sites: [
          { key: 'A', name: 'A站', type: 0, api: 'https://a.com/api' },
          { key: 'B', name: 'B站', type: 3, api: 'https://b.com/site.js' },
        ],
      },
      via: 'raw',
    }),
    fetchDoubanHot: async () => douban,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good', certExpired: false }),
    searchOne: async (api, title) => ({ title, hit: true, time: '2026-12-02 10:00:00', ep: 10, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.equal(r.stats.deepPool, 1, '脚本站不进深探池');
  assert.equal(r.stats.eliminatedUnprobed, 1, '脚本站计入「未参与播放验证」');
});

test('热片覆盖为 0 的站被淘汰（豆瓣可用且样本 >=5 部）', async () => {
  const douban5 = {
    ok: true,
    subjects: Array.from({ length: 5 }, (_, i) => ({ title: `热剧${i + 1}`, episodes_info: '更新至10集' })),
  };
  const r = await runPipeline(structuredClone(DEFAULTS), baseDeps({
    fetchDoubanHot: async () => douban5,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 2, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good', certExpired: false }),
    searchOne: async (api, title) => ({ title, hit: false, time: '', ep: null, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 1, '热片覆盖 0 全淘汰 → 主榜为空 → 不发布');
  assert.equal(r.stats.selected, 0, '热片覆盖 0 应踢出主榜');
});

test('热片样本不足 5 部时不按覆盖淘汰（避免误杀）', async () => {
  const few = { ok: true, subjects: [{ title: '热剧1', episodes_info: '更新至10集' }] };
  const r = await runPipeline(structuredClone(DEFAULTS), baseDeps({
    fetchDoubanHot: async () => few,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 2, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good', certExpired: false }),
    // 一条热片都没搜到：旧逻辑会按覆盖 0 淘汰
    searchOne: async (api, title) => ({ title, hit: false, time: '', ep: null, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.equal(r.stats.hotSource, 'douban');
  assert.equal(r.stats.selected, 1, '热片样本不足时不应按覆盖淘汰');
});

test('豆瓣不可用时降级，不按热片覆盖淘汰', async () => {
  const rt = structuredClone(DEFAULTS);
  rt.play.requirePlayable = false; // 本条只验降级逻辑，不验播放门槛
  const r = await runPipeline(rt, baseDeps({
    fetchDoubanHot: async () => ({ ok: false, subjects: [] }),
    fetchPlayUrl: async () => ({ ok: false, m3u8: '', vodName: '', vodId: '', via: '', error: '无' }),
    probePlayback: async () => ({ ok: false, mbps: 0, segOk: 0, segTotal: 0, firstSegTtfbMs: 0, level: 'fail', certExpired: false }),
    searchOne: async (api, title) => ({ title, hit: false, time: '', ep: null, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.equal(r.stats.hotSource, 'fallback');
  assert.equal(r.stats.eliminated, 0);
  assert.equal(r.stats.selected, 1, '降级时原站点应保留');
});

test('ffprobe 一次 ENOENT 后，本轮后续站不再尝试 ffprobe', async () => {
  const seen = [];
  const rt = structuredClone(DEFAULTS);
  rt.play.concurrency = 1; // 串行才有确定的先后
  const r = await runPipeline(rt, baseDeps({
    fetchDoubanHot: async () => douban,
    fetchConfig: async () => ({
      config: {
        spider: 'https://s1.com/spider.jar',
        sites: [
          { key: 'A', name: 'A站', type: 0, api: 'https://a.com/api' },
          { key: 'B', name: 'B站', type: 0, api: 'https://b.com/api' },
        ],
      },
      via: 'raw',
    }),
    probeAll: (items) => items.map((it, i) => ({
      key: it.key, url: it.url, ok: true, status: 200, ttfbMs: 90 + i * 10, bytes: 4096, error: '',
    })),
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: 'x', vodId: '1', via: 'list', error: '' }),
    probePlayback: async (url, opts) => {
      seen.push(Boolean(opts && opts.ffprobe && opts.ffprobe.enabled));
      return {
        ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good',
        certExpired: false, ffprobeMissing: seen.length === 1,
      };
    },
    searchOne: async (api, title) => ({ title, hit: true, time: '2026-12-02 10:00:00', ep: 10, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.deepEqual(seen, [true, false], '第一站尝试 ffprobe，ENOENT 后第二站应关闭');
  assert.equal(r.stats.ffprobeMissing, true);
});

test('深探池只含 CMS 直连站，脚本站不占名额也不去取流', async () => {
  const r = await runPipeline(structuredClone(DEFAULTS), baseDeps({
    fetchConfig: async () => ({
      config: {
        sites: [
          { key: 'S', name: '脚本站', type: 3, api: 'https://s.com/config.js' },
          { key: 'A', name: 'A站', type: 0, api: 'https://a.com/api' },
        ],
      },
      via: 'raw',
    }),
    fetchDoubanHot: async () => douban,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good' }),
    searchOne: async (api, title) => ({ title, hit: true, time: '2026-12-03 10:00:00', ep: 10, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.equal(r.stats.deepPool, 1, '脚本站不该进深探池');
  assert.equal(r.stats.deepProbed, 1);
});

test('达标数够 topN 就提前收工，不再空探剩余候选', async () => {
  const sites = Array.from({ length: 5 }, (_, i) => ({
    key: 'S' + i, name: '站' + i, type: 0, api: 'https://s' + i + '.com/api',
  }));
  const rt = structuredClone(DEFAULTS);
  rt.output.topN = 2;
  rt.play.concurrency = 1;
  const r = await runPipeline(rt, baseDeps({
    fetchConfig: async () => ({ config: { sites }, via: 'raw' }),
    fetchDoubanHot: async () => douban,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good' }),
    searchOne: async (api, title) => ({ title, hit: true, time: '2026-12-03 10:00:00', ep: 10, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.equal(r.stats.deepPool, 5);
  assert.equal(r.stats.deepStopped, 'enough');
  assert.equal(r.stats.deepProbed, 2);
});

test('取流失败会记原因，报告里能看出为什么没上', async () => {
  const r = await runPipeline(structuredClone(DEFAULTS), baseDeps({
    fetchDoubanHot: async () => douban,
    fetchPlayUrl: async () => ({ ok: false, m3u8: '', vodName: '', vodId: '', via: '', error: '未取到 m3u8' }),
    probePlayback: async () => ({ ok: false, mbps: 0, segOk: 0, segTotal: 0, firstSegTtfbMs: 0, level: 'fail' }),
    searchOne: async (api, title) => ({ title, hit: false, time: '', ep: null, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 1, '取流全失败 → 主榜为空 → 不发布');
  assert.deepEqual(r.stats.deepFail[0], ['未取到 m3u8', 1]);
  assert.equal(r.stats.playFetched, 0);
});

test('早停按「预估入榜数」算：能播但热片零命中的站不计数，不会提前收工', async () => {
  const sites = Array.from({ length: 3 }, (_, i) => ({
    key: 'S' + i, name: '站' + i, type: 0, api: 'https://s' + i + '.com/api',
  }));
  const douban6 = { ok: true, subjects: Array.from({ length: 6 }, (_, i) => ({
    title: '热剧' + i, episodes_info: '更新至' + (i + 2) + '集',
  })) };
  const rt = structuredClone(DEFAULTS);
  rt.output.topN = 2;
  rt.play.concurrency = 1;
  const r = await runPipeline(rt, baseDeps({
    fetchConfig: async () => ({ config: { sites }, via: 'raw' }),
    fetchDoubanHot: async () => douban6,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: 'x', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good' }),
    // 能播但一部热片都搜不到 -> coverage 0 -> 会被 requireHot 淘汰，不该算进早停
    searchOne: async (api, title) => ({ title, hit: false, time: '', ep: null, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 1, '热片零命中全淘汰 → 主榜为空 → 不发布');
  assert.equal(r.stats.eligible, 0, 'eligible 应为 0');
  assert.equal(r.stats.deepStopped, '', '不应提前收工');
  assert.equal(r.stats.deepProbed, 3, '三个站都要探完');
});

test('deepProbeN 显式配了上限就按上限截断，并记录未探数', async () => {
  const sites = Array.from({ length: 5 }, (_, i) => ({
    key: 'S' + i, name: '站' + i, type: 0, api: 'https://s' + i + '.com/api',
  }));
  const rt = structuredClone(DEFAULTS);
  rt.output.topN = 2;
  rt.play.concurrency = 1;
  rt.play.deepProbeN = 3;
  const r = await runPipeline(rt, baseDeps({
    fetchConfig: async () => ({ config: { sites }, via: 'raw' }),
    fetchDoubanHot: async () => douban,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: 'x', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good' }),
    searchOne: async (api, title) => ({ title, hit: true, time: '2026-12-03 10:00:00', ep: 10, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.equal(r.stats.deepPool, 5);
  assert.ok(r.stats.deepProbed <= 3, '不该超过上限，实际 ' + r.stats.deepProbed);
  assert.ok(r.stats.deepSkipped >= 2, '未探数应 >= 2，实际 ' + r.stats.deepSkipped);
});

test('淘汰函数返回克隆对象时，eliminatedUnprobed 按 key 统计不会误判', async () => {
  const rt = structuredClone(DEFAULTS);
  rt.play.requirePlayable = false;
  const r = await runPipeline(rt, baseDeps({
    fetchConfig: async () => ({
      config: {
        spider: 'https://s1.com/spider.jar',
        sites: [
          { key: 'A', name: 'A站', type: 0, api: 'https://a.com/api' },
          { key: 'B', name: 'B站', type: 3, api: 'https://b.com/site.js' },
        ],
      },
      via: 'raw',
    }),
    // 全部存活，但返回克隆对象：若用对象引用判断存活，会全判成「已淘汰」
    applyHardElimination: (xs) => xs.map((x) => ({ ...x })),
    fetchDoubanHot: async () => douban,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good', certExpired: false }),
    searchOne: async (api, title) => ({ title, hit: true, time: '2026-12-02 10:00:00', ep: 10, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.equal(r.stats.eliminatedUnprobed, 0, '存活但未验证的站不该算进「已淘汰且未验证」');
});

test('playable-fallback：热片全未命中但短词搜到片单时，站仍可入榜', async () => {
  const douban5 = {
    ok: true,
    subjects: Array.from({ length: 5 }, (_, i) => ({ title: `长片名热剧${i + 1}`, episodes_info: '更新至10集' })),
  };
  const r = await runPipeline(structuredClone(DEFAULTS), baseDeps({
    fetchDoubanHot: async () => douban5,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '长片名热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 2, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good', certExpired: false }),
    // 完整片名搜不到且空列表；默认短词「斗罗」能搜出片单 → 站点内容活着
    searchOne: async (api, title) => ({
      title, hit: false, time: '', ep: null, ongoing: true, error: '',
      hasResults: title === '斗罗',
    }),
  }));
  assert.equal(r.exitCode, 0, '短词兜底后不该按覆盖 0 淘汰');
  assert.equal(r.stats.playableFallback, 1);
  assert.equal(r.stats.selected, 1);
});

test('playable-fallback：热片没命中但搜索返回了别的片，直接判内容活着', async () => {
  const douban5 = {
    ok: true,
    subjects: Array.from({ length: 5 }, (_, i) => ({ title: `热剧${i + 1}`, episodes_info: '更新至10集' })),
  };
  let shortProbes = 0;
  const r = await runPipeline(structuredClone(DEFAULTS), baseDeps({
    fetchDoubanHot: async () => douban5,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 2, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good', certExpired: false }),
    searchOne: async (api, title) => {
      if (title === '斗罗' || title === '仙逆') shortProbes++;
      return { title, hit: false, time: '', ep: null, ongoing: true, error: '', hasResults: true };
    },
  }));
  assert.equal(r.exitCode, 0);
  assert.equal(r.stats.selected, 1);
  assert.equal(shortProbes, 0, '已有片单就不必再发短词探活请求');
});

test('种子源标记必须从 fetchSourceList 透传到深探池（configs.push 不能丢字段）', async () => {
  const r = await runPipeline(structuredClone(DEFAULTS), baseDeps({
    fetchSourceList: async () => [{
      name: 'LunaTV/agg-full',
      url: 'https://raw.githubusercontent.com/smallmain/moontv-aggr-config/main/full.json',
      seeded: true,
      config: {
        spider: 'https://s1.com/spider.jar',
        sites: [{ key: 'SEED', name: '种子站', type: 0, api: 'https://seed.example/api.php/provide/vod' }],
      },
    }],
    fetchDoubanHot: async () => douban,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good', certExpired: false }),
    searchOne: async (api, title) => ({ title, hit: true, time: '2026-12-02 10:00:00', ep: 10, ongoing: true, error: '' }),
  }));
  assert.equal(r.exitCode, 0);
  assert.equal(r.stats.seedPool, 1, 'seedPool 应为 1——上一轮 configs.push 丢了 seeded 导致线上恒为 0');
});

test('漏斗拆解数与 eligible 同口径：多站场景真正走到同域/热片/TTFB 三个分支', async () => {
  // 5 部热片触发 needHot；4 个站分别命中：入榜、同域重复、热片不匹配、TTFB 超标
  const hot5 = { ok: true, subjects: Array.from({ length: 5 }, (_, i) => ({
    title: `热剧${i + 1}`, episodes_info: '更新至10集',
  })) };
  const sites = [
    { key: 'A', name: 'A站', type: 0, api: 'https://a.com/api' },
    { key: 'B', name: 'B站同域', type: 0, api: 'https://a.com/api2' },
    { key: 'C', name: 'C站热片不匹配', type: 0, api: 'https://b.com/api' },
    { key: 'D', name: 'D站TTFB超标', type: 0, api: 'https://c.com/api' },
  ];
  const r = await runPipeline(structuredClone(DEFAULTS), baseDeps({
    fetchConfig: async () => ({ config: { spider: 'https://s1.com/spider.jar', sites }, via: 'raw' }),
    probeAll: (items) => items.map((it) => ({
      key: it.key, url: it.url, ok: true, status: 200,
      ttfbMs: it.key === 'D' ? 9000 : 100, bytes: 4096, error: '',
    })),
    fetchDoubanHot: async () => hot5,
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: '热剧1', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good', certExpired: false }),
    searchOne: async (api, title) => ({
      title, hit: !api.includes('b.com'), time: '2026-12-02 10:00:00', ep: 10,
      ongoing: true, error: '', hasResults: !api.includes('b.com'),
    }),
  }));
  assert.equal(r.exitCode, 0);
  const f = r.stats.eligibleFunnel;
  assert.ok(f, '必须产出漏斗拆解');
  assert.deepEqual(
    { playable: f.playable, hot: f.hotDropped, ttfb: f.ttfbDropped, dup: f.dupDropped, eligible: f.eligible },
    { playable: 4, hot: 1, ttfb: 1, dup: 1, eligible: 1 },
    '四个达标站必须分别落到四个不同分支，不能只靠单站平凡通过'
  );
  assert.equal(f.eligible, r.stats.eligible, '拆解的入榜数必须与早停口径一致');
  assert.equal(f.playable, r.stats.playable, '拆解的达标数必须与达标计数一致');
});
