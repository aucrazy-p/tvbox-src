import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchHost, isBlocked } from '../daily.mjs';

test('matchHost 裸域名匹配自身与所有子域', () => {
  assert.equal(matchHost('dgpengcheng.com', 'dgpengcheng.com'), true);
  assert.equal(matchHost('www.dgpengcheng.com', 'dgpengcheng.com'), true);
  assert.equal(matchHost('a.b.dgpengcheng.com', 'dgpengcheng.com'), true);
  assert.equal(matchHost('notdgpengcheng.com', 'dgpengcheng.com'), false);
});

test('matchHost *. 前缀只匹配子域，不含裸域', () => {
  assert.equal(matchHost('www.example.com', '*.example.com'), true);
  assert.equal(matchHost('a.b.example.com', '*.example.com'), true);
  assert.equal(matchHost('example.com', '*.example.com'), false);
});

test('matchHost 忽略大小写与端口', () => {
  assert.equal(matchHost('WWW.DGPENGCHENG.COM:8080', 'dgpengcheng.com'), true);
  assert.equal(matchHost('1.2.3.4:3535', '1.2.3.4'), true);
});

test('matchHost 不做通配前缀，避免误伤', () => {
  assert.equal(matchHost('127.0.0.2', '127.*'), false);
  assert.equal(matchHost('example.com.cn', 'example.com'), false);
});

test('isBlocked 从 URL 取 host 匹配，非法 URL 不误判', () => {
  assert.equal(isBlocked('https://www.dgpengcheng.com/api', ['dgpengcheng.com']), true);
  assert.equal(isBlocked('https://safe.com/api', ['dgpengcheng.com']), false);
  assert.equal(isBlocked('not a url', ['dgpengcheng.com']), false);
  assert.equal(isBlocked('https://safe.com', []), false);
});

test('isBlocked 对多个模式任一命中即屏蔽', () => {
  const pats = ['a.com', '*.b.com', '1.2.3.4'];
  assert.equal(isBlocked('https://x.a.com/', pats), true);
  assert.equal(isBlocked('https://sub.b.com/', pats), true);
  assert.equal(isBlocked('http://1.2.3.4:80/', pats), true);
  assert.equal(isBlocked('https://c.com/', pats), false);
});
