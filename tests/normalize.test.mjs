import { test } from 'node:test';
import assert from 'node:assert/strict';
import { absolutize, normalizeSite, collectSites } from '../daily.mjs';

const BASE = 'https://a.com/dir/c.json';

test('absolutize 处理三种相对写法', () => {
  assert.equal(absolutize('./x.json', BASE), 'https://a.com/dir/x.json');
  assert.equal(absolutize('x.json', BASE), 'https://a.com/dir/x.json');
  assert.equal(absolutize('/x.json', BASE), 'https://a.com/x.json');
});

test('absolutize 对已是绝对地址的输入原样返回', () => {
  assert.equal(absolutize('https://b.com/y.json', BASE), 'https://b.com/y.json');
  assert.equal(absolutize('http://b.com/y.json', BASE), 'http://b.com/y.json');
});

test('jar 相对路径被绝对化', () => {
  const s = normalizeSite({ key: 'X', type: 3, api: 'csp_XBPQ', jar: './spider.jar' }, BASE, '');
  assert.equal(s.jar, 'https://a.com/dir/spider.jar');
  assert.equal(s.jarUnusable, false);
});

test('jar 为 assets:// 时置空并标记不可用', () => {
  const s = normalizeSite({ key: 'X', type: 3, api: 'csp_XBPQ', jar: 'assets://x/spider.jar' }, BASE, '');
  assert.equal(s.jar, '');
  assert.equal(s.jarUnusable, true);
});

test('jar 缺失时继承全局 spider', () => {
  const s = normalizeSite({ key: 'X', type: 3, api: 'csp_XBPQ' }, BASE, 'https://a.com/s.jar');
  assert.equal(s.jar, 'https://a.com/s.jar');
});

test('ext 相对路径被绝对化，http ext 保持原样', () => {
  const a = normalizeSite({ key: 'X', type: 3, api: 'csp_XBPQ', ext: './XBPQ/x.json' }, BASE, '');
  assert.equal(a.ext, 'https://a.com/dir/XBPQ/x.json');
  const b = normalizeSite({ key: 'Y', type: 3, api: 'csp_XBPQ', ext: 'https://b.com/e.json' }, BASE, '');
  assert.equal(b.ext, 'https://b.com/e.json');
});

test('ext 是对象时原样保留，不做 URL 转换', () => {
  const s = normalizeSite({ key: 'X', type: 3, api: 'csp_WoGG', ext: { site: ['https://w.com'] } }, BASE, '');
  assert.deepEqual(s.ext, { site: ['https://w.com'] });
});

test('缺少 key 或 api 的条目被丢弃', () => {
  assert.equal(normalizeSite({ name: '无 key', api: 'https://x' }, BASE, ''), null);
  assert.equal(normalizeSite({ key: 'K' }, BASE, ''), null);
});

test('key 重复时加后缀，不丢站', () => {
  const { sites } = collectSites([
    {
      url: BASE,
      config: {
        sites: [
          { key: 'A', type: 0, api: 'https://a.com/1' },
          { key: 'A', type: 0, api: 'https://a.com/2' },
          { key: 'A', type: 0, api: 'https://a.com/3' },
        ],
      },
    },
  ]);
  assert.deepEqual(sites.map((s) => s.key), ['A', 'A-2', 'A-3']);
});

test('sites 不是数组时整源跳过并计数', () => {
  for (const bad of [null, undefined, 'str', 42, { a: 1 }]) {
    const { sites, stats } = collectSites([{ url: BASE, config: { sites: bad } }]);
    assert.equal(sites.length, 0);
    assert.equal(stats.skippedConfigs, 1);
  }
});

test('回填 sourceName 记录站点来自哪个源', () => {
  const { sites } = collectSites([
    { url: BASE, name: '某源', config: { sites: [{ key: 'A', api: 'https://a.com/1' }] } },
  ]);
  assert.equal(sites[0].sourceName, '某源');
  assert.equal(sites[0].sourceUrl, BASE);
});
