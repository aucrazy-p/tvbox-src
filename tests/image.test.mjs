import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeImageTail, sanitizeJsonControlChars, fetchConfig } from '../daily.mjs';

const PNG = readFileSync('tests/fixtures/disguise.png');

/** 合成一张带内嵌缩略图（内部也含 FFD9）的 JPEG 伪装图 */
function fakeJpeg(json) {
  const prefix = Buffer.from('gaXicZbE**', 'utf8');
  const payload = Buffer.from(prefix.toString() + Buffer.from(json, 'utf8').toString('base64'), 'utf8');
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from('thumb'), Buffer.from([0xff, 0xd9]), // 内嵌缩略图结束标记
    Buffer.from('real-image'), Buffer.from([0xff, 0xd9]), // 真正 EOI
    payload,
  ]);
}

test('decodeImageTail 从真实 PNG 样本解出配置（30 站点、25 个 csp）', () => {
  const json = decodeImageTail(PNG);
  assert.ok(json, '应解出文本');
  const cfg = JSON.parse(json);
  assert.equal(cfg.sites.length, 30);
  assert.equal(cfg.sites.filter((s) => /^csp_/i.test(String(s.api || ''))).length, 25);
});

test('decodeImageTail 从 JPEG 解出配置，且取最后一个 FFD9', () => {
  const cfgText = JSON.stringify({ sites: [{ key: 'jpg', api: 'https://j.com/api' }] });
  const json = decodeImageTail(fakeJpeg(cfgText));
  assert.ok(json);
  assert.equal(JSON.parse(json).sites[0].key, 'jpg');
});

test('decodeImageTail 对普通文本返回 null', () => {
  assert.equal(decodeImageTail(Buffer.from('{"sites":[]}')), null);
  assert.equal(decodeImageTail(Buffer.from('<html></html>')), null);
});

test('decodeImageTail 对没有 ** 分隔的图片返回 null', () => {
  const bad = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
    Buffer.from('no-separator-here'),
  ]);
  assert.equal(decodeImageTail(bad), null);
});

test('sanitizeJsonControlChars 把字符串内裸换行转义为 \\n', () => {
  const raw = '{"url":"     \nhttps://x.com/a.m3u8","k":1}';
  const cleaned = sanitizeJsonControlChars(raw);
  assert.equal(JSON.parse(cleaned).url, '     \nhttps://x.com/a.m3u8');
});

test('sanitizeJsonControlChars 不破坏已有的合法转义', () => {
  const raw = '{"a":"line1\\nline2","b":"tab\\there"}';
  const cleaned = sanitizeJsonControlChars(raw);
  assert.equal(JSON.parse(cleaned).a, 'line1\nline2');
  assert.equal(JSON.parse(cleaned).b, 'tab\there');
});

test('fetchConfig 识别 PNG 伪装图并以 image 路径返回', async () => {
  const fake = async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => {
      const ab = PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.byteLength);
      return ab;
    },
  });
  const { config, via } = await fetchConfig('https://x.com/ymshaoer', fake);
  assert.equal(via, 'image');
  assert.equal(config.sites.length, 30);
});

test('fetchConfig 对普通 JSON 仍走 raw，不受图片分支影响', async () => {
  const fake = async () => ({
    ok: true,
    status: 200,
    text: async () => '{"sites":[{"key":"plain"}]}',
  });
  const { config, via } = await fetchConfig('https://x.com/c.json', fake);
  assert.equal(via, 'raw');
  assert.equal(config.sites[0].key, 'plain');
});
