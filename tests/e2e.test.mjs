import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPipeline, DEFAULTS, encodeBase58 } from '../daily.mjs';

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
    // e2e 不联网；固定线路由 dduotv.test.mjs 单独覆盖
    fetchDduotvTokens: async () => ({ tokens: {}, errors: [] }),
    createDduotvDecoder: async () => async () => ({ code: 0, msg: '测试未注入解码' }),
    fetchSourceList: async () => [{ name: 'S1', url: 'https://s1.com/c.json' }],
    fetchConfig: async () => ({
      config: { spider: 'https://s1.com/spider.jar', sites: [{ key: 'A', name: 'A站', type: 0, api: 'https://a.com/api' }] },
      via: 'raw',
    }),
    checkJars: async (urls) => new Map(urls.map((u) => [u, true])),
    resolveCspOrigins: async () => ({ resolved: new Map(), stats: { cspTotal: 0, panA: 0, panB: 0, resolvedCount: 0, unresolved: 0, nonCsp: 1, unusableHost: 0, configHost: 0 } }),
    probeAll: okProbe,
    publish: async () => ({ ok: true, local: { ok: true }, sftp: null }),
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
  // 豆瓣首页站置顶（sites[0]），不计入 topN
  assert.equal(cfg.sites.length, 2);
  assert.equal(cfg.sites[0].key, 'mrbone-douban');
  assert.equal(cfg.sites[0].api, 'csp_Douban');
  assert.equal(cfg.sites[1].key, 'A');

  assert.ok(existsSync(join(r.runDir, 'report.md')));
  assert.ok(existsSync(join(r.runDir, 'sources.txt')));
});

test('固定线路解码成功时插到 Mr.Bone 后面并写出静态播放文件', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'tv-e2e-pinned-'));
  const r = await runPipeline(structuredClone(DEFAULTS), makeDeps({
    outDir,
    fetchDduotvTokens: async () => ({ tokens: { BBA: 'jjkk-x', co: 'co-x', qsvip: 'qsvip-x' }, errors: [] }),
    createDduotvDecoder: async () => async (token, source) => ({
      code: 1, msg: '解码成功', data: `https://cdn.example.com/${source}.m3u8`,
    }),
  }));
  assert.equal(r.exitCode, 0);
  const cfg = JSON.parse(readFileSync(join(r.runDir, 'config.json'), 'utf8'));
  assert.equal(cfg.sites[0].key, 'mrbone-douban');
  assert.deepEqual(cfg.sites.slice(1, 4).map((s) => s.key), [
    'dduotv-bba', 'dduotv-co', 'dduotv-qsvip',
  ]);
  for (const name of ['dduotv-bba.json', 'dduotv-co.json', 'dduotv-qsvip.json']) {
    assert.ok(existsSync(join(r.runDir, name)), '缺静态播放文件: ' + name);
  }
  assert.match(readFileSync(join(r.runDir, 'report.md'), 'utf8'), /固定线路（解码成功即写入/);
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
