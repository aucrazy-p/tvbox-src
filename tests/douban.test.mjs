import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOngoing, fetchDoubanHot, buildHotList } from '../daily.mjs';

test('isOngoing 只认「更新至X集」，排除「X集全」与空值', () => {
  assert.equal(isOngoing('更新至8集'), true);
  assert.equal(isOngoing('更新至第12集'), true);
  assert.equal(isOngoing('26集全'), false);
  assert.equal(isOngoing('全16集'), false);
  assert.equal(isOngoing('-'), false);
  assert.equal(isOngoing(''), false);
});

test('fetchDoubanHot 合并热门与国产剧两榜，带 Referer 与极简 UA', async () => {
  const hits = [];
  const fake = async (u, init) => {
    hits.push({ u, ua: init.headers['User-Agent'], ref: init.headers.Referer });
    const tag = new URL(u).searchParams.get('tag');
    const list = tag === '热门'
      ? [{ title: '两京十五日', episodes_info: '26集全' }, { title: '古乐风华录', episodes_info: '更新至8集' }]
      : [{ title: '古乐风华录', episodes_info: '更新至8集' }, { title: '风生水起', episodes_info: '更新至16集' }];
    return { ok: true, status: 200, text: async () => JSON.stringify({ subjects: list }) };
  };
  const r = await fetchDoubanHot({ fetchImpl: fake });
  assert.equal(r.ok, true);
  assert.equal(hits.length, 2);
  assert.ok(hits.every((h) => h.ua === 'Mozilla/5.0' && h.ref === 'https://movie.douban.com/'));
  assert.equal(r.subjects.length, 3, '去重后应剩 3 部');
});

test('fetchDoubanHot 单个榜单失败时仍返回另一个榜单', async () => {
  const fake = async (u) => {
    if (new URL(u).searchParams.get('tag') === '热门') throw new Error('ETIMEDOUT');
    return { ok: true, status: 200, text: async () => JSON.stringify({ subjects: [{ title: '风生水起', episodes_info: '更新至16集' }] }) };
  };
  const r = await fetchDoubanHot({ fetchImpl: fake });
  assert.equal(r.ok, true);
  assert.equal(r.subjects.length, 1);
});

test('fetchDoubanHot 全部失败时 ok=false，不抛错', async () => {
  const fake = async () => { throw new Error('ENOTFOUND'); };
  const r = await fetchDoubanHot({ fetchImpl: fake });
  assert.equal(r.ok, false);
  assert.equal(r.subjects.length, 0);
});

test('buildHotList 只留连载剧并取前 N 部，自带集数', async () => {
  const subjects = [
    { title: '两京十五日', episodes_info: '26集全' },
    { title: '古乐风华录', episodes_info: '更新至8集' },
    { title: '风生水起', episodes_info: '更新至16集' },
    { title: '不为人知的故事', episodes_info: '更新至11集' },
    { title: '某电影', episodes_info: '-' },
  ];
  const list = buildHotList(subjects, 3);
  assert.equal(list.length, 3);
  assert.deepEqual(list.map((x) => x.title), ['古乐风华录', '风生水起', '不为人知的故事']);
  assert.equal(list[0].ep, 8);
});

test('buildHotList 连载剧不足 N 部时按实际数量返回', () => {
  const subjects = [{ title: 'A', episodes_info: '更新至1集' }, { title: 'B', episodes_info: '30集全' }];
  assert.equal(buildHotList(subjects, 10).length, 1);
});

test('豆瓣非 JSON 响应时 fetchDoubanHot 返回 ok=false', async () => {
  const fake = async () => ({ ok: true, status: 200, text: async () => '<html>验证页</html>' });
  const r = await fetchDoubanHot({ fetchImpl: fake });
  assert.equal(r.ok, false);
});
