import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPipeline, DEFAULTS, encodeBase58, BLUE_SITE_FALLBACK } from '../daily.mjs';

function makeDeps(over = {}) {
  const okProbe = (items) =>
    items.map((it) => ({
      key: it.key,
      url: it.url,
      ok: true,
      status: 200,
      ttfbMs: 100,
      bytes: 4096,
      error: '',
    }));

  return {
    // e2e 聚焦主流程装配，深度探测由 pipeline.test.mjs 单独覆盖
    fetchDoubanHot: async () => ({ ok: false, subjects: [] }),
    fetchPlayUrl: async () => ({ ok: true, m3u8: 'https://p.com/a.m3u8', vodName: 'A', vodId: '1', via: 'list', error: '' }),
    probePlayback: async () => ({ ok: true, mbps: 3, segOk: 3, segTotal: 3, firstSegTtfbMs: 100, level: 'good', error: '' }),
    searchOne: async () => ({ hit: false, time: '', ep: null, ongoing: true, error: '' }),
    scoreHotSearch: () => new Map(),
    applyHardElimination: (xs) => xs,
    computeFinalScore: () => 0,
    fetchSourceList: async () => [{ name: 'S1', url: 'https://s1.com/c.json' }],
    fetchConfig: async () => ({
      config: { spider: 'https://s1.com/spider.jar', sites: [{ key: 'A', name: 'A站', type: 0, api: 'https://a.com/api' }] },
      via: 'raw',
    }),
    checkJars: async (urls) => new Map(urls.map((u) => [u, true])),
    resolveCspOrigins: async () => ({ resolved: new Map(), stats: { cspTotal: 0, panA: 0, panB: 0, resolvedCount: 0, unresolved: 0, nonCsp: 1, unusableHost: 0, configHost: 0 } }),
    probeAll: okProbe,
    publish: async () => ({ ok: true, local: { ok: true }, sftp: null }),
    fetchBlueSource: async () => ({
      site: structuredClone(BLUE_SITE_FALLBACK),
      spider: './jar/spider.jar;md5;' + 'b'.repeat(32),
      source: 'fallback',
    }),
    fetchSubscriptionList: async () => ({ urls: [], source: 'fallback', excluded: 0 }),
    fetchBinaryAsset: async (url) => ({
      ok: true,
      buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      md5: /panda/.test(url) ? '5c98ab9adb1c5ae8aecc03749fc007fb' : 'b'.repeat(32),
    }),
    logger: { log() {}, warn() {}, error() {} },
    ...over,
  };
}

test('源列表为空时 exit 1，且不发布', async () => {
  let published = false;
  const r = await runPipeline(
    structuredClone(DEFAULTS),
    makeDeps({
      fetchSourceList: async () => [],
      publish: async () => { published = true; return { ok: true }; },
      outDir: mkdtempSync(join(tmpdir(), 'tv-e2e-')),
    })
  );
  assert.equal(r.exitCode, 1);
  assert.equal(published, false);
});

test('源列表抓取抛错时 exit 1，错误信息保留', async () => {
  const r = await runPipeline(
    structuredClone(DEFAULTS),
    makeDeps({
      fetchSourceList: async () => { throw new Error('SourceListEmpty: 页面改版'); },
      outDir: mkdtempSync(join(tmpdir(), 'tv-e2e-')),
    })
  );
  assert.equal(r.exitCode, 1);
  assert.match(r.error, /SourceListEmpty/);
});

test('全部配置解析失败时 exit 1', async () => {
  const r = await runPipeline(
    structuredClone(DEFAULTS),
    makeDeps({
      fetchConfig: async () => { throw new Error('无法解析'); },
      outDir: mkdtempSync(join(tmpdir(), 'tv-e2e-')),
    })
  );
  assert.equal(r.exitCode, 1);
});

test('正常流程 exit 0，产物写入 out/<时间戳>/', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'tv-e2e-'));
  const r = await runPipeline(structuredClone(DEFAULTS), makeDeps({ outDir }));

  assert.equal(r.exitCode, 0);
  assert.ok(r.runDir, '应返回本次运行目录');

  const cfgPath = join(r.runDir, 'config.json');
  assert.ok(existsSync(cfgPath), 'config.json 应存在');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  assert.ok(Array.isArray(cfg.sites));
  // 豆瓣首页站置顶（sites[0]），蓝光源固定 sites[1]，主榜站点后移
  assert.equal(cfg.sites.length, 3);
  assert.equal(cfg.sites[0].key, 'mrbone-douban');
  assert.equal(cfg.sites[0].api, 'csp_Douban');
  assert.equal(cfg.sites[1].key, 'bubu-blue');
  assert.equal(cfg.sites[2].key, 'A');

  assert.ok(existsSync(join(r.runDir, 'report.md')));
  assert.ok(existsSync(join(r.runDir, 'sources.txt')));
});

test('latest 指向本次运行目录', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'tv-e2e-'));
  const r = await runPipeline(structuredClone(DEFAULTS), makeDeps({ outDir }));
  const latest = join(outDir, 'latest');
  const hasLink = existsSync(latest);
  const hasTxt = existsSync(join(outDir, 'latest.txt'));
  assert.ok(hasLink || hasTxt, 'latest 软链或 latest.txt 至少存在一个');
  if (hasTxt) assert.equal(readFileSync(join(outDir, 'latest.txt'), 'utf8').trim(), r.runDir);
});

test('dry-run 不写产物也不发布', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'tv-e2e-'));
  let published = false;
  const r = await runPipeline(
    structuredClone(DEFAULTS),
    makeDeps({ outDir, publish: async () => { published = true; return { ok: true }; } }),
    { dryRun: true }
  );
  assert.equal(r.exitCode, 0);
  assert.equal(published, false);
  assert.equal(readdirSync(outDir).length, 0, 'dry-run 不应产生任何文件');
});

test('发布失败但本机成功时 exit 仍为 0', async () => {
  const r = await runPipeline(
    structuredClone(DEFAULTS),
    makeDeps({
      outDir: mkdtempSync(join(tmpdir(), 'tv-e2e-')),
      publish: async () => ({ ok: true, local: { ok: true }, sftp: { ok: false, error: 'auth' } }),
    })
  );
  assert.equal(r.exitCode, 0);
});

test('本机发布失败时 exit 1', async () => {
  const r = await runPipeline(
    structuredClone(DEFAULTS),
    makeDeps({
      outDir: mkdtempSync(join(tmpdir(), 'tv-e2e-')),
      publish: async () => ({ ok: false, local: { ok: false, error: 'EACCES' }, sftp: null }),
    })
  );
  assert.equal(r.exitCode, 1);
});

test('主榜为空时不写产物、不发布（避免用空配置覆盖线上）', async () => {
  let published = false;
  const r = await runPipeline(structuredClone(DEFAULTS), makeDeps({
    probePlayback: async () => ({ ok: false, mbps: 0, segOk: 0, segTotal: 3, firstSegTtfbMs: 0, level: 'fail', error: '分片失败(HTTP 403)' }),
    publish: async () => { published = true; return { ok: true }; },
    outDir: mkdtempSync(join(tmpdir(), 'tv-empty-')),
  }));
  assert.equal(r.exitCode, 1);
  assert.equal(published, false, '主榜为空时绝不能发布');
  assert.match(r.error, /主榜为空/);
});

test('端到端：豆瓣与蓝光动态共用 spider.jar，pandaQ 不再下载，全局 spider 不变', async () => {
  let pubFiles = null;
  const outDir = mkdtempSync(join(tmpdir(), 'tv-e2e-blue-'));
  const deps = makeDeps({
    outDir,
    publish: async (rt, files) => { pubFiles = files; return { ok: true, local: { ok: true }, sftp: null }; },
    fetchBlueSource: async () => ({
      site: structuredClone(BLUE_SITE_FALLBACK),
      spider: './jar/spider.jar;md5;' + 'b'.repeat(32),
      source: 'fallback',
    }),
    fetchBinaryAsset: async (url) => ({
      ok: true,
      buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      md5: /panda/.test(url) ? '5c98ab9adb1c5ae8aecc03749fc007fb' : 'b'.repeat(32),
    }),
  });
  const r = await runPipeline(structuredClone(DEFAULTS), deps);
  assert.equal(r.exitCode, 0);
  const cfg = JSON.parse(readFileSync(join(r.runDir, 'config.json'), 'utf8'));
  assert.equal(cfg.sites[0].key, 'mrbone-douban');
  assert.equal(cfg.sites[1].key, 'bubu-blue');
  assert.equal(cfg.sites[1].api, 'csp_YunDuo');
  assert.equal(cfg.sites[1].jar, `./spider.jar;md5;${'b'.repeat(32)}`);
  assert.equal(cfg.sites[0].jar, cfg.sites[1].jar, '豆瓣应动态复用当天 spider.jar 声明');
  assert.equal(cfg.spider, 'https://s1.com/spider.jar', '全局 spider 必须保持 pickSpider 结果不变');
  assert.ok(Buffer.isBuffer(pubFiles['spider.jar']), 'spider.jar 必须以 Buffer 发布');
  assert.equal(pubFiles['pandaQ261201.png'], undefined, '复用 spider.jar 时不再下载/发布 pandaQ');
  assert.equal(existsSync(join(r.runDir, 'pandaQ261201.png')), false);
  assert.equal(readFileSync(join(r.runDir, 'spider.jar'))[0], 0x50);
  assert.equal(r.stats.featuredJar, '复用蓝光源 spider.jar');
});

test('蓝光源关闭或 jar 本地化失败时，豆瓣回退到独立 pandaQ jar', async () => {
  for (const mode of ['disabled', 'download-fail']) {
    const runtime = structuredClone(DEFAULTS);
    if (mode === 'disabled') runtime.source.githubBlue.enabled = false;
    let pubFiles = null;
    const r = await runPipeline(runtime, makeDeps({
      outDir: mkdtempSync(join(tmpdir(), 'tv-e2e-fallback-')),
      publish: async (rt, files) => { pubFiles = files; return { ok: true, local: { ok: true }, sftp: null }; },
      fetchBinaryAsset: async (url) => {
        if (/panda/.test(url)) {
          return { ok: true, buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]), md5: '5c98ab9adb1c5ae8aecc03749fc007fb' };
        }
        return mode === 'download-fail'
          ? { ok: false, error: 'stub' }
          : { ok: true, buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]), md5: 'b'.repeat(32) };
      },
    }));
    assert.equal(r.exitCode, 0, mode);
    const cfg = JSON.parse(readFileSync(join(r.runDir, 'config.json'), 'utf8'));
    assert.equal(cfg.sites[0].jar, './pandaQ261201.png;md5;5c98ab9adb1c5ae8aecc03749fc007fb', mode);
    assert.ok(Buffer.isBuffer(pubFiles['pandaQ261201.png']), mode);
  }
});

test('mrbone.json 外挂 123.txt 源：我们的仓排第一，外部源跟进，publicBaseUrl 必填', async () => {
  const external = [
    { name: '饭太硬', url: 'http://a.test/1' },
    { name: '嗷呜', url: 'http://a.test/8' },
  ];
  const outDir = mkdtempSync(join(tmpdir(), 'tv-e2e-mrbone-'));
  const runtime = structuredClone(DEFAULTS);
  runtime.publish.publicBaseUrl = 'https://fm.785211.xyz';
  const deps = makeDeps({
    outDir,
    fetchSubscriptionList: async () => ({ urls: external, source: 'live', excluded: 6 }),
  });
  const r = await runPipeline(runtime, deps);
  assert.equal(r.exitCode, 0);
  assert.equal(r.stats.subscriptionList.count, 2);
  assert.equal(r.stats.subscriptionList.source, 'live');
  const mb = JSON.parse(readFileSync(join(r.runDir, 'mrbone.json'), 'utf8'));
  assert.deepEqual(mb.urls, [
    { name: 'Mr.Bone', url: 'https://fm.785211.xyz/config.json' },
    ...external,
  ]);
  const report = readFileSync(join(r.runDir, 'report.md'), 'utf8');
  assert.match(report, /多仓外部源/);
});

test('subscriptionList.enabled=false 时不抓取，报告标记 disabled 而非 fallback', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'tv-e2e-mrbone-off-'));
  const runtime = structuredClone(DEFAULTS);
  runtime.source.subscriptionList.enabled = false;
  let called = false;
  const deps = makeDeps({
    outDir,
    fetchSubscriptionList: async () => { called = true; return { urls: [], source: 'live', excluded: 0 }; },
  });
  const r = await runPipeline(runtime, deps);
  assert.equal(r.exitCode, 0);
  assert.equal(called, false);
  assert.equal(r.stats.subscriptionList.source, 'disabled');
});

test('mrbone.json：publicBaseUrl 为空时不生成（即使抓到外部源）', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'tv-e2e-mrbone-none-'));
  const deps = makeDeps({
    outDir,
    fetchSubscriptionList: async () => ({ urls: [{ name: 'A', url: 'http://a.test' }], source: 'live', excluded: 0 }),
  });
  const r = await runPipeline(structuredClone(DEFAULTS), deps);
  assert.equal(r.exitCode, 0);
  assert.equal(existsSync(join(r.runDir, 'mrbone.json')), false);
});

test('产物含 luna.txt：Base58 编码的 luna.json，订阅地址可用', async () => {
  let pubFiles = null;
  const outDir = mkdtempSync(join(tmpdir(), 'tv-lunatxt-'));
  const r = await runPipeline(structuredClone(DEFAULTS), makeDeps({
    outDir,
    publish: async (rt, files) => { pubFiles = files; return { ok: true, local: { ok: true }, sftp: null }; },
  }));
  assert.equal(r.exitCode, 0);
  assert.ok(pubFiles && pubFiles['luna.txt'], '发布文件必须含 luna.txt');
  const json = pubFiles['luna.json'];
  assert.ok(json.endsWith('\n'), 'luna.json 应以换行结尾，与生态格式一致');
  assert.equal(pubFiles['luna.txt'], encodeBase58(Buffer.from(json, 'utf8')), 'luna.txt 必须是 json 的 Base58 编码');
  assert.ok(readFileSync(join(r.runDir, 'luna.txt'), 'utf8'), 'luna.txt 也应落盘到产物目录');
});
