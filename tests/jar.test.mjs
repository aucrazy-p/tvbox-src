import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkJars } from '../daily.mjs';

test('200 记为可用，404 记为不可用，空串直接 false', async () => {
  const fake = async (u) => ({ ok: String(u).includes('good'), status: String(u).includes('good') ? 200 : 404 });
  const m = await checkJars(['https://x/good.jar', 'https://x/bad.jar', ''], fake);
  assert.equal(m.get('https://x/good.jar'), true);
  assert.equal(m.get('https://x/bad.jar'), false);
  assert.equal(m.get(''), false);
});

test('抛异常的 URL 记为不可用，不中断其他检测', async () => {
  const fake = async (u) => {
    if (String(u).includes('boom')) throw new Error('ECONNRESET');
    return { ok: true, status: 200 };
  };
  const m = await checkJars(['https://x/boom.jar', 'https://x/ok.jar'], fake);
  assert.equal(m.get('https://x/boom.jar'), false);
  assert.equal(m.get('https://x/ok.jar'), true);
});

test('assets:// 与非法地址一律 false，不发请求', async () => {
  let calls = 0;
  const fake = async () => { calls++; return { ok: true, status: 200 }; };
  const m = await checkJars(['assets://x/spider.jar', 'not a url'], fake);
  assert.equal(m.get('assets://x/spider.jar'), false);
  assert.equal(m.get('not a url'), false);
  assert.equal(calls, 0);
});

test('同一 URL 只探测一次', async () => {
  let calls = 0;
  const fake = async () => { calls++; return { ok: true, status: 200 }; };
  await checkJars(['https://x/a.jar', 'https://x/a.jar', 'https://x/a.jar'], fake);
  assert.equal(calls, 1);
});
