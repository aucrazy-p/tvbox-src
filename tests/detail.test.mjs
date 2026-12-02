import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchDetail, parseEpisodes, extractFirstPlayUrl } from '../daily.mjs';

test('parseEpisodes 解析更新至第X集（连载中）', () => {
  assert.deepEqual(parseEpisodes('更新至第12集'), { ep: 12, total: null, ongoing: true });
  assert.deepEqual(parseEpisodes('更新至12集'), { ep: 12, total: null, ongoing: true });
  assert.deepEqual(parseEpisodes('第12集'), { ep: 12, total: null, ongoing: true });
});

test('parseEpisodes 解析全X集（完结）', () => {
  assert.deepEqual(parseEpisodes('全16集'), { ep: 16, total: 16, ongoing: false });
  assert.deepEqual(parseEpisodes('16集全'), { ep: 16, total: 16, ongoing: false });
  assert.deepEqual(parseEpisodes('完结'), { ep: null, total: null, ongoing: false });
});

test('parseEpisodes 解析更新至第X集/共Y集', () => {
  assert.deepEqual(parseEpisodes('更新至第12集/共40集'), { ep: 12, total: 40, ongoing: true });
});

test('parseEpisodes 对电影标记返回 null，不参与剧集评分', () => {
  for (const r of ['HD', '正片', '抢先版', 'TC', '', null, undefined]) {
    assert.equal(parseEpisodes(r).ep, null, String(r));
  }
});

test('extractFirstPlayUrl 从 # 与 $ 分隔的播放列表取第一个地址', () => {
  const raw = '第01集$https://play.com/a/index.m3u8#第02集$https://play.com/b/index.m3u8';
  assert.equal(extractFirstPlayUrl(raw), 'https://play.com/a/index.m3u8');
});

test('extractFirstPlayUrl 支持 $$$ 多播放源分隔', () => {
  const raw = '第1集$https://src1.com/a.m3u8$$$第1集$https://src2.com/b.m3u8';
  assert.equal(extractFirstPlayUrl(raw), 'https://src1.com/a.m3u8');
});

test('extractFirstPlayUrl 对非 http 或空值返回 null', () => {
  assert.equal(extractFirstPlayUrl(''), null);
  assert.equal(extractFirstPlayUrl('第1集$assets://local/a.m3u8'), null);
  assert.equal(extractFirstPlayUrl(null), null);
});

test('fetchDetail 拉 ac=detail&pg=1 并返回结构化片单', async () => {
  const hits = [];
  const fake = async (u, init) => {
    hits.push({ u, ua: init.headers['User-Agent'] });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        list: [
          {
            vod_name: '某热剧',
            vod_time: '2026-12-02 10:00:00',
            vod_remarks: '更新至第12集',
            vod_play_url: '第1集$https://play.com/a.m3u8',
          },
        ],
      }),
    };
  };
  const r = await fetchDetail('https://x.com/api.php/provide/vod/', { fetchImpl: fake });
  assert.equal(r.ok, true);
  assert.equal(r.list.length, 1);
  assert.equal(r.list[0].name, '某热剧');
  assert.equal(r.list[0].ep, 12);
  assert.equal(r.list[0].ongoing, true);
  assert.equal(r.list[0].m3u8, 'https://play.com/a.m3u8');
  assert.equal(hits[0].u, 'https://x.com/api.php/provide/vod/?ac=detail&pg=1');
  assert.equal(hits[0].ua, 'okhttp/3.12.0');
});

test('fetchDetail 对已带 ? 的 api 用 & 追加参数', async () => {
  let url = '';
  const fake = async (u) => { url = u; return { ok: true, status: 200, text: async () => '{"list":[]}' }; };
  await fetchDetail('https://x.com/api.php?from=app', { fetchImpl: fake });
  assert.equal(url, 'https://x.com/api.php?from=app&ac=detail&pg=1');
});

test('fetchDetail 返回空 list 时 ok=false，不抛错', async () => {
  const fake = async () => ({ ok: true, status: 200, text: async () => '{"list":[]}' });
  const r = await fetchDetail('https://x.com/api/', { fetchImpl: fake });
  assert.equal(r.ok, false);
  assert.equal(r.list.length, 0);
});

test('fetchDetail 返回非 JSON 时 ok=false 并记录原因', async () => {
  const fake = async () => ({ ok: true, status: 200, text: async () => '<html>forbidden</html>' });
  const r = await fetchDetail('https://x.com/api/', { fetchImpl: fake });
  assert.equal(r.ok, false);
  assert.match(r.error, /JSON/);
});

test('fetchDetail 请求失败时 ok=false 且不抛错', async () => {
  const fake = async () => { throw new Error('ECONNRESET'); };
  const r = await fetchDetail('https://x.com/api/', { fetchImpl: fake });
  assert.equal(r.ok, false);
  assert.match(r.error, /ECONNRESET/);
});
