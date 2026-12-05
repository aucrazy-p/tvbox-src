import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, fetchSourceList, lunaToConfig, parseZhuijuResources, expandWarehouse, toLunaApiSite, collectSites, encodeBase58, safeHost } from '../daily.mjs';

// ───────────────────────── fixtures ─────────────────────────

const LUNA = {
  cache_time: 7200,
  api_site: {
    'iqiyizyapi.com': {
      name: '🎬-爱奇艺-',
      api: 'https://iqiyizyapi.com/api.php/provide/vod',
      detail: 'https://iqiyizyapi.com',
    },
    'dbzy.tv': {
      name: '🔞豆瓣资源',
      api: 'https://caiji.dbzy5.com/api.php/provide/vod',
      detail: 'https://dbzy.tv',
    },
    'mtzy.me': {
      name: '🎬茅台资源',
      api: 'https://caiji.maotaizy.cc/api.php/provide/vod',
      detail: 'https://mtzy.me',
      disabled: true,
    },
    'bad.one': {
      name: '🎬坏源',
      api: 'ftp://not-http/api.php/provide/vod',
      detail: 'https://bad.one',
    },
  },
};

const ZHUIJU = {
  version: 1,
  updated_at: '2026-11-30',
  resources: [
    {
      id: 'fantaiying', name: '饭太硬', url: 'http://www.饭太硬.net/tv',
      category: 'tvbox_config', tags: ['tvbox'],
      verification: { status: 'recommended', last_checked: '2026-12-02' },
    },
    {
      id: 'lunli', name: '伦理接口', url: 'http://47.96.82.41:5188/rose/18/xgg.json',
      category: 'tvbox_config', tags: ['18+'],
      verification: { status: 'recommended' },
    },
    {
      id: 'dead', name: '已死源', url: 'http://dead.example/x.json',
      category: 'tvbox_config', tags: [],
      verification: { status: 'removed' },
    },
    {
      id: 'fongmi', name: 'FongMi TV', url: 'https://github.com/FongMi/TV',
      category: 'open_source', tags: [],
      verification: { status: 'recommended' },
    },
    {
      id: 'xiaobox', name: '小盒子多仓', url: 'http://xhztv.top/dc',
      category: 'tvbox_config', tags: [],
      verification: { status: 'recommended' },
    },
  ],
};

/** 按 URL 子串分发的假 fetch */
function stubFetch(routes) {
  return async (url) => {
    for (const [match, make] of routes) {
      if (url.includes(match)) return make();
    }
    return { ok: false, status: 404, text: async () => '' };
  };
}

const jsonResponse = (obj) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify(obj),
});

// ───────────────────────── N1 纯函数 ─────────────────────────

test('lunaToConfig 转标准 sites，剔除🔞/disabled/非法api', () => {
  const cfg = lunaToConfig(LUNA);
  assert.equal(cfg.sites.length, 1);
  const s = cfg.sites[0];
  assert.equal(s.key, 'luna_iqiyizyapi.com');
  assert.equal(s.name, '🎬-爱奇艺-');
  assert.equal(s.type, 0);
  assert.equal(s.api, 'https://iqiyizyapi.com/api.php/provide/vod');
  assert.equal(s.remark, undefined);
});

test('lunaToConfig 保留 _comment 为 remark', () => {
  const withComment = {
    api_site: {
      'x.com': { name: '🎬X', api: 'https://x.com/api.php/provide/vod', _comment: '污染搜索结果' },
    },
  };
  const cfg = lunaToConfig(withComment);
  assert.equal(cfg.sites[0].remark, '污染搜索结果');
});

test('lunaToConfig includeAdult 放开🔞，disabled 仍剔除', () => {
  const cfg = lunaToConfig(LUNA, { includeAdult: true });
  assert.equal(cfg.sites.length, 2);
  assert.ok(cfg.sites.every((s) => s.api.startsWith('http')));
});

test('lunaToConfig 空/非法输入返回空 sites，不抛错', () => {
  assert.deepEqual(lunaToConfig(null).sites, []);
  assert.deepEqual(lunaToConfig({}).sites, []);
  assert.deepEqual(lunaToConfig({ api_site: {} }).sites, []);
});

test('parseZhuijuResources 只取 tvbox_config，剔除 removed/成人/非法url', () => {
  const out = parseZhuijuResources(ZHUIJU);
  assert.deepEqual(out, [
    { name: '饭太硬', url: 'http://www.饭太硬.net/tv' },
    { name: '小盒子多仓', url: 'http://xhztv.top/dc' },
  ]);
});

test('parseZhuijuResources includeAdult 放开成人条目，removed 仍剔除', () => {
  const out = parseZhuijuResources(ZHUIJU, { includeAdult: true });
  assert.ok(out.some((x) => x.name === '伦理接口'));
  assert.ok(!out.some((x) => x.name === '已死源'));
});

test('parseZhuijuResources 空输入返回空数组', () => {
  assert.deepEqual(parseZhuijuResources(null), []);
  assert.deepEqual(parseZhuijuResources({}), []);
});

test('expandWarehouse 识别 urls 与 storeHouse 两种多仓形状', () => {
  assert.deepEqual(
    expandWarehouse({ urls: [{ name: 'SVIP', url: 'https://a/b.json' }, { name: '备用', url: 'https://c/d.json' }] }),
    [
      { name: 'SVIP', url: 'https://a/b.json' },
      { name: '备用', url: 'https://c/d.json' },
    ]
  );
  assert.deepEqual(
    expandWarehouse({ storeHouse: [{ sourceName: 'X', sourceUrl: 'https://e/f.json' }] }),
    [{ name: 'X', url: 'https://e/f.json' }]
  );
});

test('expandWarehouse 普通配置返回 null，不误伤', () => {
  assert.equal(expandWarehouse({ sites: [{ key: 'a', api: 'x' }] }), null);
  assert.equal(expandWarehouse({ sites: [], urls: [] }), null);
  assert.equal(expandWarehouse({ foo: 1 }), null);
  assert.equal(expandWarehouse(null), null);
  assert.deepEqual(expandWarehouse({ urls: [{ name: 'x' }] }), []);
});

test('expandWarehouse 展开上限 20 个子源', () => {
  const big = {
    urls: Array.from({ length: 30 }, (_, i) => ({ name: 'n' + i, url: 'https://x/' + i + '.json' })),
  };
  assert.equal(expandWarehouse(big).length, 20);
});

// ───────────────────────── N6 luna.json 导出 ─────────────────────────

test('toLunaApiSite 取 CMS 站转 api_site 格式，csp/jar 不进，按域去重', () => {
  const main = [
    { key: 'csp:x', name: 'X云', domain: 'x.com', type: 3, api: 'csp_XYun', jar: 'https://j/spider.jar' },
    { key: 'a', name: 'A站', domain: 'a.com', type: 0, api: 'https://a.com/api.php/provide/vod', jar: '' },
    { key: 'a2', name: 'A站备用', domain: 'a.com', type: 0, api: 'https://a2.com/api.php/provide/vod', jar: '' },
    { key: 'b', name: 'B站', domain: 'b.com', type: 0, api: 'https://b.com/api.php/provide/vod', jar: 'https://j/other.jar' },
    { key: 'c', name: 'C站', domain: '', type: 0, api: 'not-a-url', jar: '' },
  ];
  const out = toLunaApiSite(main);
  assert.equal(out.cache_time, 7200);
  const keys = Object.keys(out.api_site);
  assert.deepEqual(keys, ['a.com']);
  assert.equal(out.api_site['a.com'].name, 'A站');
  assert.equal(out.api_site['a.com'].api, 'https://a.com/api.php/provide/vod');
  assert.equal(out.api_site['a.com'].detail, 'https://a.com');
});

test('toLunaApiSite 空输入返回空 api_site', () => {
  const out = toLunaApiSite([]);
  assert.equal(out.cache_time, 7200);
  assert.deepEqual(Object.keys(out.api_site), []);
});

// ───────────────────────── N4 集成：fetchSourceList ─────────────────────────

test('DEFAULTS 带 luna/zhuiju 默认配置', () => {
  assert.equal(DEFAULTS.source.luna.enabled, true);
  assert.equal(DEFAULTS.source.luna.includeAdult, false);
  assert.ok(Array.isArray(DEFAULTS.source.luna.url), 'luna 默认是多源数组');
  assert.ok(DEFAULTS.source.luna.url.some((u) => /hafrey1\/LunaTV-config/.test(u)));
  assert.ok(DEFAULTS.source.luna.url.some((u) => /moontv-aggr-config\/main\/full\.json/.test(u)));
  assert.ok(DEFAULTS.source.luna.url.some((u) => /moontv-aggr-config\/main\/lite\.json/.test(u)));
  assert.equal(DEFAULTS.source.zhuiju.enabled, true);
  assert.match(DEFAULTS.source.zhuiju.url, /awesome-zhuiju-free/);
});

test('fetchSourceList 追加 LunaTV 内联配置与 zhuiju 源', async () => {
  const f = stubFetch([
    ['raw.githubusercontent.com/hafrey1', () => jsonResponse(LUNA)],
    ['awesome-zhuiju-free', () => jsonResponse(ZHUIJU)],
  ]);
  const list = await fetchSourceList({ source: { listUrl: 'https://juwan.example/jsonlist' } }, f);
  const luna = list.find((x) => typeof x.name === 'string' && x.name.startsWith('LunaTV/'));
  assert.ok(luna, '应有 LunaTV 条目');
  assert.equal(luna.config.sites.length, 1);
  assert.ok(list.some((x) => x.url === 'http://www.饭太硬.net/tv'), '应有 zhuiju 单仓');
  assert.ok(list.some((x) => x.url === 'http://xhztv.top/dc'), '应有 zhuiju 多仓');
});

test('juwanhezi 全挂但 luna/zhuiju 可用时不再抛 SourceListEmpty', async () => {
  const f = stubFetch([
    ['raw.githubusercontent.com/hafrey1', () => jsonResponse(LUNA)],
    ['awesome-zhuiju-free', () => jsonResponse(ZHUIJU)],
  ]);
  const list = await fetchSourceList(
    { source: { listUrl: 'https://juwan.example/jsonlist', extraUrls: [] } },
    f
  );
  assert.ok(list.length >= 2);
});

test('luna feed 挂了不影响其余源列表', async () => {
  const f = stubFetch([
    ['raw.githubusercontent.com/hafrey1', () => ({ ok: false, status: 500, text: async () => '' })],
    ['awesome-zhuiju-free', () => jsonResponse(ZHUIJU)],
  ]);
  const list = await fetchSourceList({ source: { listUrl: 'https://juwan.example/jsonlist' } }, f);
  assert.ok(!list.some((x) => typeof x.name === 'string' && x.name.startsWith('LunaTV/')));
  assert.ok(list.some((x) => x.url === 'http://www.饭太硬.net/tv'));
});

test('luna.enabled=false 关闭 feed', async () => {
  const f = stubFetch([
    ['raw.githubusercontent.com/hafrey1', () => jsonResponse(LUNA)],
    ['awesome-zhuiju-free', () => jsonResponse(ZHUIJU)],
  ]);
  const list = await fetchSourceList(
    { source: { listUrl: 'https://juwan.example/jsonlist', luna: { enabled: false } } },
    f
  );
  assert.ok(!list.some((x) => typeof x.name === 'string' && x.name.startsWith('LunaTV/')));
});

test('luna.url 多源数组：全部并发进池，单份挂掉不影响其余，且打 seeded 标记', async () => {
  const f = stubFetch([
    ['hafrey1/LunaTV-config', () => jsonResponse(LUNA)],
    ['moontv-aggr-config/main/full.json', () => jsonResponse({ api_site: {
      'full.example': { name: '🎬Full源', api: 'https://full.example/api.php/provide/vod' },
    } })],
    ['moontv-aggr-config/main/lite.json', () => ({ ok: false, status: 500, text: async () => '' })],
    ['awesome-zhuiju-free', () => jsonResponse(ZHUIJU)],
  ]);
  const list = await fetchSourceList({ source: { listUrl: 'https://juwan.example/jsonlist' } }, f);
  const seeded = list.filter((x) => x.seeded === true);
  assert.equal(seeded.length, 2, '三份源挂一份，剩两份应照常进池');
  assert.ok(seeded.every((x) => x.name.startsWith('LunaTV/')));
  assert.ok(seeded.some((x) => x.url.includes('full.json')));
  assert.ok(!seeded.some((x) => x.url.includes('lite.json')));
});

test('老配置 luna.url 为单个字符串时仍可用', async () => {
  const f = stubFetch([
    ['hafrey1/LunaTV-config', () => jsonResponse(LUNA)],
    ['awesome-zhuiju-free', () => jsonResponse(ZHUIJU)],
  ]);
  const list = await fetchSourceList({
    source: {
      listUrl: 'https://juwan.example/jsonlist',
      luna: { url: 'https://raw.githubusercontent.com/hafrey1/LunaTV-config/main/LunaTV-config.json' },
    },
  }, f);
  assert.equal(list.filter((x) => x.seeded === true).length, 1);
});

test('collectSites 把 seeded 标记写到站点', () => {
  const { sites } = collectSites([{
    url: 'https://raw.githubusercontent.com/smallmain/moontv-aggr-config/main/full.json',
    name: 'LunaTV/agg-full',
    seeded: true,
    config: { sites: [{ key: 'seed', api: 'https://seed.example/api.php/provide/vod' }] },
  }]);
  assert.equal(sites[0].seeded, true);
  assert.equal(sites[0].sourceName, 'LunaTV/agg-full');
});

test('encodeBase58：标准 Bitcoin 字母表，含 UTF-8 与空串', () => {
  assert.equal(encodeBase58(Buffer.from('hello world', 'utf8')), 'StV1DL6CwTryKyV');
  assert.equal(encodeBase58(Buffer.from('{"a":1}', 'utf8')), '5feE1XZ5wJ');
  assert.equal(encodeBase58(Buffer.from('', 'utf8')), '');
  assert.match(encodeBase58(Buffer.from('中文内容', 'utf8')), /^[1-9A-HJ-NP-Za-km-z]+$/);
});

test('safeHost：去 www 前缀，端口与大小写照旧归一', () => {
  assert.equal(safeHost('https://www.iqiyizyapi.com/api.php'), 'iqiyizyapi.com');
  assert.equal(safeHost('http://WWW.Example.COM:8080/x'), 'example.com:8080');
  assert.equal(safeHost('https://caiji.moduapi.cc/api'), 'caiji.moduapi.cc');
});

test('toLunaApiSite：www 变体与非 www 视为同域，只留先到的一个', () => {
  const out = toLunaApiSite([
    { key: 'a', name: '带www', api: 'https://www.iqiyizyapi.com/api.php/provide/vod', domain: 'www.iqiyizyapi.com', type: 0 },
    { key: 'b', name: '不带www', api: 'https://iqiyizyapi.com/api.php/provide/vod', domain: 'iqiyizyapi.com', type: 0 },
  ]);
  assert.equal(Object.keys(out.api_site).length, 1, 'www 变体不该占两个名额');
  assert.equal(Object.keys(out.api_site)[0], 'iqiyizyapi.com');
  assert.equal(out.api_site['iqiyizyapi.com'].name, '带www');
});
