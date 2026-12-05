import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPinnedStaticJson,
  buildPinnedSite,
  insertPinnedSites,
  buildPinnedEntries,
  renderReport,
} from '../daily.mjs';

test('buildPinnedStaticJson 产出可直接播的 CMS 列表，播放地址原样保留', () => {
  const url = 'https://cdn.example.com/video.mp4?x-tos-authkey=abc';
  const json = buildPinnedStaticJson({ name: 'B8蓝光', playUrl: url });
  assert.equal(json.code, 1);
  assert.equal(json.list.length, 1);
  assert.equal(json.list[0].vod_play_from, 'B8蓝光');
  assert.equal(json.list[0].vod_play_url, `第1集$${url}`);
});

test('buildPinnedSite 产出 type=1、不可搜索的固定站点', () => {
  const site = buildPinnedSite({
    key: 'dduotv-bba',
    name: 'B8蓝光（固定）',
    file: 'dduotv-bba.json',
    baseUrl: 'https://fm.example.com/',
  });
  assert.deepEqual(site, {
    key: 'dduotv-bba',
    name: 'B8蓝光（固定）',
    type: 1,
    api: 'https://fm.example.com/dduotv-bba.json',
    searchable: 0,
    quickSearch: 0,
    filterable: 0,
  });
});

test('insertPinnedSites 把固定线路插到 Mr.Bone·豆瓣 后面，原顺序不变', () => {
  const sites = [
    { key: 'mrbone-douban', name: 'Mr.Bone·豆瓣' },
    { key: 'a', name: 'A' },
    { key: 'b', name: 'B' },
  ];
  const pinned = [{ key: 'dduotv-bba' }, { key: 'dduotv-co' }, { key: 'dduotv-qsvip' }];
  const out = insertPinnedSites(sites, pinned);
  assert.deepEqual(out.map((s) => s.key), [
    'mrbone-douban', 'dduotv-bba', 'dduotv-co', 'dduotv-qsvip', 'a', 'b',
  ]);
});

test('fetchDduotvTokens 从详情与聚合接口取 BBA/qsvip/co，不取 NB', async () => {
  const { fetchDduotvTokens } = await import('../daily.mjs');
  const calls = [];
  const fake = async (url) => {
    calls.push(url);
    if (url.includes('get_detail')) return {
      ok: true,
      json: async () => ({ data: [{
        vod_play_from: 'PAN1$$$zijianm3u8$$$NBY$$$qsvip$$$BBA',
        vod_play_url: '1$PAN1-x$$$1$zijian-x$$$1$NBY-x$$$1$qsvip-x$$$1$jjkk-x',
      }] }),
    };
    return {
      ok: true,
      json: async () => ({ data: [
        { vod_play_from: 'co', vod_play_url: '1$co-x' },
        { vod_play_from: 'jsm3u8', vod_play_url: '1$https://x/a.m3u8' },
      ] }),
    };
  };
  const r = await fetchDduotvTokens({ baseUrl: 'https://dduotv01.top', vodId: 168459, fetchImpl: fake });
  assert.deepEqual(r.tokens, { BBA: 'jjkk-x', qsvip: 'qsvip-x', co: 'co-x' });
  assert.equal(calls.length, 2);
});

test('buildPinnedEntries 只接三条蓝光，B8/青山失败时各重试三次', async () => {
  const calls = { BBA: 0, qsvip: 0, co: 0, NBY: 0, PAN1: 0 };
  const decode = async (token, source) => {
    calls[source]++;
    if (source === 'BBA' && calls.BBA < 2) return { code: 0, msg: '线路暂时停用' };
    if (source === 'qsvip' && calls.qsvip < 3) return { code: 0, msg: 'API返回错误' };
    return { code: 1, msg: '解码成功', data: `https://cdn.example.com/${source}.m3u8` };
  };
  const r = await buildPinnedEntries({
    tokens: {
      BBA: 'jjkk-test',
      qsvip: 'qsvip-test',
      co: 'co-test',
      NBY: 'nby-test',
      PAN1: 'pan-test',
    },
    decode,
    baseUrl: 'https://fm.example.com/',
  });
  assert.deepEqual(r.sites.map((s) => s.key), ['dduotv-bba', 'dduotv-co', 'dduotv-qsvip']);
  assert.deepEqual(Object.keys(r.files), ['dduotv-bba.json', 'dduotv-co.json', 'dduotv-qsvip.json']);
  assert.equal(calls.BBA, 2);
  assert.equal(calls.qsvip, 3);
  assert.equal(calls.NBY, 0, 'NB 不该被解码');
  assert.equal(calls.PAN1, 0, 'PAN1 不该被解码');
});

test('B8 解码失败时用七天内缓存地址继续写入，并标注来自缓存', async () => {
  const r = await buildPinnedEntries({
    tokens: { BBA: 'a', co: 'c', qsvip: 'q' },
    decode: async () => ({ code: 0, msg: '线路暂时停用' }),
    baseUrl: 'https://fm.example.com/',
    cache: { BBA: { url: 'https://cdn.example.com/cached.mp4', ts: Date.now() - 86400000 } },
  });
  assert.deepEqual(r.sites.map((s) => s.key), ['dduotv-bba']);
  assert.match(r.files['dduotv-bba.json'].list[0].vod_play_url, /cached\.mp4/);
  assert.ok(r.warnings.some((w) => /缓存/.test(w)));
});

test('B8 缓存超过七天不再使用', async () => {
  const r = await buildPinnedEntries({
    tokens: { BBA: 'a' },
    decode: async () => ({ code: 0, msg: '线路暂时停用' }),
    cache: { BBA: { url: 'https://cdn.example.com/old.mp4', ts: Date.now() - 8 * 86400000 } },
  });
  assert.equal(r.sites.length, 0);
  assert.match(r.failures[0].msg, /停用/);
});

test('renderReport 单列固定线路与跳过原因', () => {
  const md = renderReport([], {
    pinned: {
      sites: [{ name: 'B8蓝光（固定）', api: 'https://fm.example.com/dduotv-bba.json' }],
      failures: [{ source: 'NB', msg: '没有 token' }],
      warnings: ['publicBaseUrl 为空'],
    },
  });
  assert.match(md, /固定线路/);
  assert.match(md, /B8蓝光（固定）/);
  assert.match(md, /跳过 NB：没有 token/);
  assert.match(md, /publicBaseUrl 为空/);
});

test('buildPinnedEntries 解码失败的线路跳过并记原因，成功线路照常写入', async () => {
  const decode = async (token, source) => {
    if (source === 'BBA') return { code: 0, msg: '线路暂时停用' };
    if (source === 'qsvip') return { code: 0, msg: 'API返回错误' };
    return { code: 1, msg: '解码成功', data: 'https://cdn.example.com/co.m3u8' };
  };
  const r = await buildPinnedEntries({
    tokens: { BBA: 'a', qsvip: 'b', co: 'c' },
    decode,
    baseUrl: '',
  });
  assert.deepEqual(r.sites.map((s) => s.key), ['dduotv-co']);
  assert.equal(r.failures.length, 2);
  assert.match(r.failures.find((f) => f.source === 'BBA').msg, /停用/);
  assert.equal(r.sites[0].api, 'dduotv-co.json', 'publicBaseUrl 为空时用相对路径');
  assert.ok(r.warnings.some((w) => /publicBaseUrl/.test(w)), '应提醒远程不可用');
});
