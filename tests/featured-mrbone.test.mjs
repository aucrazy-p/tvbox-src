import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFeatured, buildMrbone, formatBeijingTime } from '../daily.mjs';

const featured = {
  enabled: true,
  key: 'mrbone-douban',
  name: 'Mr.Bone·豆瓣',
  type: 3,
  api: 'csp_Douban',
  jar: 'http://w.junce.dpdns.org/pandaQ261201.png;md5;5c98ab9adb1c5ae8aecc03749fc007fb',
  searchable: 0,
  quickSearch: 0,
};

test('appendFeatured 把豆瓣站放到 sites[0]（FongMi 默认首页）且不改动原有站点', () => {
  const sites = [{ key: 'a', name: 'A', type: 1, api: 'https://a.com/api' }];
  const r = appendFeatured(sites, featured);
  assert.equal(r.added, true);
  assert.equal(r.sites.length, 2);
  assert.equal(r.sites[0].key, 'mrbone-douban');
  assert.equal(r.sites[0].api, 'csp_Douban');
  assert.equal(r.sites[0].jar, featured.jar);
  assert.deepEqual(r.sites[1], sites[0], '原站点整体后移，内容不变');
  assert.equal(sites.length, 1, '不原地修改入参数组');
});

test('appendFeatured enabled=false 时不追加', () => {
  const sites = [{ key: 'a' }];
  const r = appendFeatured(sites, { ...featured, enabled: false });
  assert.equal(r.added, false);
  assert.equal(r.sites.length, 1);
});

test('appendFeatured jar 没有 md5 锁定时不追加', () => {
  const r = appendFeatured([], { ...featured, jar: 'http://w.junce.dpdns.org/x.png' });
  assert.equal(r.added, false);
  assert.equal(r.reason, 'jar-needs-md5');
});

test('appendFeatured jar 主机命中黑名单时不追加', () => {
  const r = appendFeatured([], { ...featured, jar: 'http://bad.example.com/x.png;md5;0123456789abcdef0123456789abcdef' }, ['bad.example.com']);
  assert.equal(r.added, false);
  assert.equal(r.reason, 'jar-blocked');
});

test('appendFeatured key 与已有站点冲突时不追加并给出原因', () => {
  const sites = [{ key: 'mrbone-douban', name: 'x', type: 1, api: 'https://x.com' }];
  const r = appendFeatured(sites, featured);
  assert.equal(r.added, false);
  assert.equal(r.reason, 'duplicate-key');
  assert.equal(r.sites.length, 1);
});

test('appendFeatured api 或 jar 为空时不追加', () => {
  const sites = [];
  assert.equal(appendFeatured(sites, { ...featured, api: '' }).added, false);
  assert.equal(appendFeatured(sites, { ...featured, jar: '' }).added, false);
});

test('buildMrbone 生成 FongMi 多仓格式，末尾斜杠自动去掉', () => {
  const r = buildMrbone('https://fm.785211.xyz/', 'Mr.Bone');
  assert.deepEqual(r.urls, [{ name: 'Mr.Bone', url: 'https://fm.785211.xyz/config.json' }]);
});

test('buildMrbone 顶层带 generatedAt（北京时间 +08:00），便于判断每日更新是否中断', () => {
  const r = buildMrbone('https://fm.785211.xyz', 'Mr.Bone', [], new Date('2026-12-06T22:12:20Z'));
  assert.match(r.generatedAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \+08:00$/);
  // UTC 22:12 应显示为北京时间次日 06:12
  assert.equal(r.generatedAt, '2026-12-07 06:12:20 +08:00');
});

test('formatBeijingTime 跨日不退回前一天（UTC 23:59 → 次日 07:59）', () => {
  assert.equal(formatBeijingTime(new Date('2026-12-06T23:59:59Z')), '2026-12-07 07:59:59 +08:00');
});

test('buildMrbone publicBaseUrl 为空时返回 null', () => {
  assert.equal(buildMrbone('', 'Mr.Bone'), null);
  assert.equal(buildMrbone(undefined, 'Mr.Bone'), null);
});

test('buildMrbone 带 externalUrls：我们的仓排第一，外部源跟进', () => {
  const external = [
    { name: '饭太硬', url: 'http://a.test/1' },
    { name: '嗷呜', url: 'http://a.test/8' },
  ];
  const r = buildMrbone('https://fm.785211.xyz/', 'Mr.Bone', external);
  assert.deepEqual(r.urls, [
    { name: 'Mr.Bone', url: 'https://fm.785211.xyz/config.json' },
    { name: '饭太硬', url: 'http://a.test/1' },
    { name: '嗷呜', url: 'http://a.test/8' },
  ]);
});

test('buildMrbone 不传 externalUrls 时行为与旧版一致', () => {
  const r = buildMrbone('https://fm.785211.xyz', 'Mr.Bone');
  assert.deepEqual(r.urls, [{ name: 'Mr.Bone', url: 'https://fm.785211.xyz/config.json' }]);
});
