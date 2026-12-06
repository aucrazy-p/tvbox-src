import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSubscriptionList, DEFAULTS } from '../daily.mjs';

const EXCLUDE = ['戏曲音乐', '少儿频道', '南风', '二月红', '菜妮丝', '小虎斑'];

const rawList = [
  { name: '饭太硬', url: 'http://a.test/1' },
  { name: '饭太硬（备用）', url: 'http://a.test/2' },
  { name: '小米', url: 'http://a.test/3' },
  { name: '肥猫', url: 'http://a.test/4' },
  { name: '王二小', url: 'http://a.test/5' },
  { name: '摸鱼儿', url: 'http://a.test/6' },
  { name: '潇洒', url: 'http://a.test/7' },
  { name: '嗷呜', url: 'http://a.test/8' },
  { name: '小虎斑', url: 'http://a.test/9' },
  { name: '菜妮丝', url: 'http://a.test/10' },
  { name: '二月红', url: 'http://a.test/11' },
  { name: '南风', url: 'http://a.test/12' },
  { name: '少儿频道', url: 'http://a.test/13' },
  { name: '戏曲音乐', url: 'http://a.test/14' },
];

const fakeFetch = (payload, status = 200) => async () => {
  const bytes = Buffer.from(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    text: async () => payload,
  };
};

test('DEFAULTS.source.subscriptionList 含 123.txt 地址与 6 个剔除名单', () => {
  const cfg = DEFAULTS.source.subscriptionList;
  assert.equal(cfg.enabled, true);
  assert.match(cfg.url, /12586\.kstore\.space\/123\.txt$/);
  assert.deepEqual(cfg.excludeNames, EXCLUDE);
});

test('抓取 14 条剔除 6 条 → 8 条，顺序与上游一致', async () => {
  const body = '//收集于网络\n' + JSON.stringify({ urls: rawList });
  const r = await fetchSubscriptionList('https://x.test/123.txt', EXCLUDE, {
    fetchImpl: fakeFetch(body),
  });
  assert.equal(r.source, 'live');
  assert.equal(r.excluded, 6);
  assert.deepEqual(r.urls.map((x) => x.name), [
    '饭太硬', '饭太硬（备用）', '小米', '肥猫', '王二小', '摸鱼儿', '潇洒', '嗷呜',
  ]);
});

test('name 带前后空格仍能剔除（trim 后全等）', async () => {
  const list = [{ name: '  南风  ', url: 'http://a.test/x' }, { name: '肥猫', url: 'http://a.test/y' }];
  const r = await fetchSubscriptionList('https://x.test/a', EXCLUDE, {
    fetchImpl: fakeFetch(JSON.stringify({ urls: list })),
  });
  assert.deepEqual(r.urls.map((x) => x.name), ['肥猫']);
  assert.equal(r.excluded, 1);
});

test('相似名不被误伤（不用 includes）', async () => {
  const list = [
    { name: '南风影视', url: 'http://a.test/1' },
    { name: '戏曲音乐剧场', url: 'http://a.test/2' },
  ];
  const r = await fetchSubscriptionList('https://x.test/a', EXCLUDE, {
    fetchImpl: fakeFetch(JSON.stringify({ urls: list })),
  });
  assert.equal(r.urls.length, 2);
  assert.equal(r.excluded, 0);
});

test('非法条目丢弃：缺 name / 缺 url / 非对象', async () => {
  const list = [
    { name: '肥猫', url: 'http://a.test/ok' },
    { name: '无URL' },
    { url: 'http://a.test/noname' },
    null,
    'string-item',
  ];
  const r = await fetchSubscriptionList('https://x.test/a', [], {
    fetchImpl: fakeFetch(JSON.stringify({ urls: list })),
  });
  assert.deepEqual(r.urls, [{ name: '肥猫', url: 'http://a.test/ok' }]);
});

test('重复 url 去重（保留首次）', async () => {
  const list = [
    { name: 'A', url: 'http://a.test/1' },
    { name: 'B', url: 'http://a.test/1' },
  ];
  const r = await fetchSubscriptionList('https://x.test/a', [], {
    fetchImpl: fakeFetch(JSON.stringify({ urls: list })),
  });
  assert.deepEqual(r.urls, [{ name: 'A', url: 'http://a.test/1' }]);
});

test('urls 非数组时返回 fallback 空数组，不抛错', async () => {
  const r = await fetchSubscriptionList('https://x.test/a', [], {
    fetchImpl: fakeFetch(JSON.stringify({ urls: 'oops' })),
  });
  assert.deepEqual(r.urls, []);
  assert.equal(r.source, 'fallback');
  assert.ok(r.error);
});

test('HTTP 失败返回 fallback 空数组，不抛错', async () => {
  const r = await fetchSubscriptionList('https://x.test/a', [], {
    fetchImpl: fakeFetch('not found', 404),
  });
  assert.deepEqual(r.urls, []);
  assert.equal(r.source, 'fallback');
  assert.ok(r.error);
});
