import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fetchBinaryAsset, DEFAULTS } from '../daily.mjs';

const fakeFetch = (bytes, status = 200) => async () => ({
  ok: status >= 200 && status < 300,
  status,
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  text: async () => bytes.toString('utf8'),
});

test('二进制抓取：PK 头 + md5 相符返回 ok', async () => {
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
  const md5 = createHash('md5').update(bytes).digest('hex');
  const r = await fetchBinaryAsset('https://x.test/spider.jar', {
    requirePk: true, expectedMd5: md5, fetchImpl: fakeFetch(bytes),
  });
  assert.equal(r.ok, true);
  assert.equal(r.md5, md5);
  assert.deepEqual(r.buffer, bytes);
});

test('二进制抓取：HTML 错误页被 PK 校验拦下', async () => {
  const r = await fetchBinaryAsset('https://x.test/spider.jar', {
    requirePk: true, fetchImpl: fakeFetch(Buffer.from('<html>404</html>')),
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /PK/);
});

test('二进制抓取：md5 不符返回 md5Mismatch 但不抛错', async () => {
  const r = await fetchBinaryAsset('https://x.test/a.jar', {
    expectedMd5: '0'.repeat(32), fetchImpl: fakeFetch(Buffer.from([0x50, 0x4b])),
  });
  assert.equal(r.ok, false);
  assert.equal(r.md5Mismatch, true);
});

test('二进制抓取：HTTP 404 不抛错，返回失败原因', async () => {
  const r = await fetchBinaryAsset('https://x.test/missing.jar', {
    fetchImpl: fakeFetch(Buffer.from('nope'), 404),
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /404/);
});

test('DEFAULTS 新增 githubBlue 与 asset 段', () => {
  assert.equal(DEFAULTS.source.githubBlue.api, 'csp_YunDuo');
  assert.equal(DEFAULTS.source.githubBlue.url, 'https://raw.githubusercontent.com/qist/tvbox/master/jsm.json');
  assert.equal(DEFAULTS.asset.retries, 2);
});
