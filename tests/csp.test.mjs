import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyPan, extractOriginFromExt, resolveCspOrigins } from '../daily.mjs';

const BASE = 'https://a.com/dir/c.json';

test('A 类 17 种解析器全部命中黑名单', () => {
  const a = [
    'PanQuark', 'PanAli', 'PanUC', 'PanUc', 'PanBaidu', 'PanXunlei', 'PanTianyi',
    'Pan123', 'PanGuangya', 'PanConfigGuard', 'MyPanGuard', 'MyDriveGuard',
    'AListGuard', 'WebDAVGuard', 'EmbyGuard', 'EmbyDiyGuard', 'FakeAi115ShareGuard',
  ];
  for (const n of a) assert.equal(classifyPan('csp_' + n), 'A', n);
  assert.equal(a.length, 17);
});

test('B 类 13 种解析器命中，且不与 A 类重叠', () => {
  const b = [
    'PanWebShare', 'PanWebShare123', 'PanWebShareKF', 'PanWebQu', 'PanSou',
    'SixVGuard', 'JPJGuard', 'BttwooGuard', 'SeedhubGuard', 'Jianpian', 'New6v',
    'Xunlei8', 'MeijuMi',
  ];
  for (const n of b) assert.equal(classifyPan('csp_' + n), 'B', n);
  assert.equal(b.length, 13);
});

test('普通 csp 与非法输入返回 null', () => {
  assert.equal(classifyPan('csp_XBPQ'), null);
  assert.equal(classifyPan('csp_Douban'), null);
  assert.equal(classifyPan(''), null);
  assert.equal(classifyPan(null), null);
});

test('ext 为纯 URL 时直接作为源站', async () => {
  assert.equal(await extractOriginFromExt('https://www.xb6v.com/', BASE, null), 'https://www.xb6v.com/');
  assert.equal(await extractOriginFromExt('http://x.com', BASE, null), 'http://x.com');
});

test('ext 是相对 json 路径时读取其 主页url', async () => {
  const fake = async () => ({ 主页url: 'https://xmvod520.com/' });
  assert.equal(await extractOriginFromExt('./XBPQ/x.json', BASE, fake), 'https://xmvod520.com/');
});

test('ext 是绝对 URL 且指向 json 时也要拉取解析，不能把配置托管站当源站', async () => {
  const fake = async () => ({ 主页url: 'https://real-site.com/' });
  const o = await extractOriginFromExt('https://gh-proxy.com/raw/x/XBPQ/a.json', BASE, fake);
  assert.equal(o, 'https://real-site.com/');
});

test('ext 指向 json 但拉不到时返回 null，不退回 json 地址本身', async () => {
  const fake = async () => { throw new Error('404'); };
  assert.equal(await extractOriginFromExt('https://gh-proxy.com/x/a.json', BASE, fake), null);
});

test('ext json 里没有 主页url 时返回 null', async () => {
  const fake = async () => ({ 分类url: 'https://x.com/list' });
  assert.equal(await extractOriginFromExt('./XBPQ/x.json', BASE, fake), null);
});

test('ext 为对象且含 site 数组时取第一个合法 URL', async () => {
  assert.equal(
    await extractOriginFromExt({ site: ['https://www.wogg.net', 'https://b.com'] }, BASE, null),
    'https://www.wogg.net'
  );
});

test('ext 为 {json:路径} 时再跟一层', async () => {
  const fake = async () => ({ 主页url: 'https://bili.example.com/' });
  assert.equal(
    await extractOriginFromExt({ json: './json/bili.json' }, BASE, fake),
    'https://bili.example.com/'
  );
});

test('ext 对象里含 url 字段时取出', async () => {
  assert.equal(
    await extractOriginFromExt({ url: 'https://c.example.com' }, BASE, null),
    'https://c.example.com'
  );
});

test('ext 为空、加密串、内部代号时返回 null，不猜', async () => {
  assert.equal(await extractOriginFromExt('', BASE, null), null);
  assert.equal(await extractOriginFromExt('uqGL1bNENExT7/h', BASE, null), null);
  assert.equal(await extractOriginFromExt({ config: 'AppV7Dsx' }, BASE, null), null);
  assert.equal(await extractOriginFromExt(null, BASE, null), null);
  assert.equal(await extractOriginFromExt(undefined, BASE, null), null);
});

test('ext json 拉取失败时返回 null 而不抛错', async () => {
  const fake = async () => { throw new Error('404'); };
  assert.equal(await extractOriginFromExt('./XBPQ/x.json', BASE, fake), null);
});

test('递归不超过 3 层，防死循环', async () => {
  let calls = 0;
  const fake = async () => { calls++; return { json: './again.json' }; };
  assert.equal(await extractOriginFromExt({ json: './x.json' }, BASE, fake), null);
  assert.ok(calls <= 3, 'calls=' + calls);
});

test('resolveCspOrigins 跳过 A 类、标记 B 类、跳过非 csp', async () => {
  const sites = [
    { key: 'a1', api: 'csp_PanQuark', ext: '', sourceUrl: BASE },
    { key: 'b1', api: 'csp_PanWebShare', ext: 'https://p.com/', sourceUrl: BASE },
    { key: 'c1', api: 'csp_XBPQ', ext: 'https://x.com/', sourceUrl: BASE },
    { key: 'd1', api: 'https://x.com/api', type: 0, sourceUrl: BASE },
    { key: 'e1', api: 'csp_Douban', ext: '', sourceUrl: BASE },
  ];
  const { resolved, stats } = await resolveCspOrigins(sites, null);
  assert.ok(!resolved.has('a1'), 'A 类应被完全跳过');
  assert.equal(resolved.get('b1').pan, 'B');
  assert.equal(resolved.get('c1').origin, 'https://x.com/');
  assert.ok(!resolved.has('d1'), '非 csp 不进这一步');
  assert.ok(!resolved.has('e1'), 'ext 为空解析不出源站');
  assert.equal(stats.panA, 1);
  assert.equal(stats.panB, 1);
  assert.equal(stats.resolvedCount, 2);
  assert.equal(stats.unresolved, 1, 'e1 应记为 unresolved 而不是 unusableHost');
});

test('源站域名与配置源同域时被剔除（配置托管站不是影视源站）', async () => {
  const sites = [
    { key: 'k1', api: 'csp_XBPQ', ext: 'https://kstore.vip/real.json', sourceUrl: 'https://kstore.vip/c.json' },
  ];
  const fake = async () => ({ 主页url: 'https://kstore.vip' });
  const { resolved, stats } = await resolveCspOrigins(sites, fake);
  assert.equal(resolved.size, 0);
  assert.equal(stats.configHost, 1);
});

test('本机与内网地址不作为源站', async () => {
  const sites = [
    { key: 'k1', api: 'csp_XBPQ', ext: 'http://127.0.0.1:9978/file/x.json', sourceUrl: BASE },
    { key: 'k2', api: 'csp_XBPQ', ext: 'http://192.168.1.5/x.json', sourceUrl: BASE },
  ];
  const fake = async () => ({ 主页url: 'http://127.0.0.1:9978/' });
  const { resolved, stats } = await resolveCspOrigins(sites, fake);
  assert.equal(resolved.size, 0);
  assert.equal(stats.unusableHost, 2);
});

test('同一 ext json 只拉取一次', async () => {
  let calls = 0;
  const fake = async () => { calls++; return { 主页url: 'https://same.com/' }; };
  const sites = [
    { key: 'k1', api: 'csp_XBPQ', ext: './same.json', sourceUrl: BASE },
    { key: 'k2', api: 'csp_XBPQ', ext: './same.json', sourceUrl: BASE },
    { key: 'k3', api: 'csp_XBPQ', ext: './same.json', sourceUrl: BASE },
  ];
  const { resolved } = await resolveCspOrigins(sites, fake);
  assert.equal(resolved.size, 3);
  assert.equal(calls, 1);
});

// ── T1: csp 站真实 API 端点识别 ───────────────────────────────

test('extractCmsApiFromExt 从 ext 配置里读出标准 CMS api', async () => {
  const { extractCmsApiFromExt } = await import('../daily.mjs');
  const fake = async () => ({ 主页url: 'https://site.com/', sites: [{ api: 'https://site.com/api.php/provide/vod/' }] });
  assert.equal(
    await extractCmsApiFromExt('./XBPQ/x.json', BASE, fake),
    'https://site.com/api.php/provide/vod/'
  );
});

test('extractCmsApiFromExt 跳过网页模板型 api（含 {cateId}）', async () => {
  const { extractCmsApiFromExt } = await import('../daily.mjs');
  const fake = async () => ({ sites: [{ api: 'https://site.com/vodshow/id/{cateId}/page{catePg}' }] });
  assert.equal(await extractCmsApiFromExt('./x.json', BASE, fake), null);
});

test('extractCmsApiFromExt 配置里没有 sites 时返回 null，不猜', async () => {
  const { extractCmsApiFromExt } = await import('../daily.mjs');
  const fake = async () => ({ 主页url: 'https://site.com/' });
  assert.equal(await extractCmsApiFromExt('./x.json', BASE, fake), null);
});

test('extractCmsApiFromExt 拉取失败返回 null 而不抛错', async () => {
  const { extractCmsApiFromExt } = await import('../daily.mjs');
  const fake = async () => { throw new Error('404'); };
  assert.equal(await extractCmsApiFromExt('./x.json', BASE, fake), null);
});

test('resolveCspOrigins 把 www 源站归一为裸主域，供后续同域去重使用', async () => {
  const sites = [
    { key: 'www', api: 'csp_XBPQ', ext: 'https://www.a.com/', sourceUrl: 'https://cfg.com/c.json' },
  ];
  const { resolved } = await resolveCspOrigins(sites, null);
  assert.equal(resolved.get('www').domain, 'a.com');
});

test('resolveCspOrigins 结果带回 api 与 kind，供探测目标使用', async () => {
  let calls = 0;
  const fake = async (url) => {
    calls++;
    if (String(url).includes('web.com')) return { 主页url: 'https://web.com/' };
    return { 主页url: 'https://site.com/', sites: [{ api: 'https://site.com/api.php/provide/vod/' }] };
  };
  const sites = [
    { key: 'cms1', api: 'csp_XBPQ', ext: './x.json', sourceUrl: BASE },
    { key: 'web1', api: 'csp_Douban', ext: 'https://web.com/', sourceUrl: BASE },
  ];
  const { resolved } = await resolveCspOrigins(sites, fake);
  assert.equal(resolved.get('cms1').api, 'https://site.com/api.php/provide/vod/');
  assert.equal(resolved.get('cms1').kind, 'cms');
  assert.equal(resolved.get('web1').api, null);
  assert.equal(resolved.get('web1').kind, 'web');
  assert.ok(calls <= 2, '同一个 ext 不应重复拉取多次，calls=' + calls);
});
