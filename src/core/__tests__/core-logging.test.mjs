// 共享核心测试：日志脱敏（src/core/logging.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isSensitiveKey,
  REDACTED_KEYS,
  REDACTED_TEXT,
  redactText,
  redactValue,
  sanitizeUrl,
} from '../logging.mjs';

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) freeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

test('REDACTED_KEYS 与 isSensitiveKey：敏感字段名识别', () => {
  assert.equal(REDACTED_KEYS.includes('cookie'), true);
  assert.equal(REDACTED_KEYS.includes('authorization'), true);
  assert.equal(REDACTED_KEYS.includes('token'), true);
  assert.equal(REDACTED_KEYS.includes('password'), true);
  assert.equal(REDACTED_KEYS.includes('proxyPassword'), true);
  assert.equal(REDACTED_KEYS.includes('secret'), true);
  assert.equal(REDACTED_KEYS.includes('setupKey'), true);
  for (const key of ['cookie', 'Cookie', 'cookies', 'set-cookie', 'authorization', 'Authorization', 'token', 'accessToken', 'access_token', 'refresh-token', 'password', 'passwd', 'pwd', 'proxyPassword', 'proxy_password', 'secret', 'clientSecret', 'setupKey', 'setup_key', 'X-Hongguo-Setup-Key', 'apiKey', 'api_key', 'sessionId', 'privateKey', 'signature', 'xsrf', 'Auth']) {
    assert.equal(isSensitiveKey(key), true, `expected sensitive: ${key}`);
  }
  for (const key of ['title', 'url', 'quality', 'seriesId', 'episodeVid', 'progress', 'message', 'tokenCount', 'keyboard', '', null, 5]) {
    assert.equal(isSensitiveKey(key), false, `expected not sensitive: ${String(key)}`);
  }
});

test('redactValue：敏感键整体脱敏、安全字段保留、不修改入参', () => {
  const input = freeze({
    cookie: 'sessionid=abc',
    Authorization: 'Bearer secret-token',
    proxyPassword: 'p@ss',
    safe: 'visible',
    nested: {
      password: 'pw',
      setupKey: 'k',
      list: [1, 'two', { token: 't' }, false],
    },
    numbers: [0, 1.5],
  });
  const output = redactValue(input);
  assert.equal(output.cookie, REDACTED_TEXT);
  assert.equal(output.Authorization, REDACTED_TEXT);
  assert.equal(output.proxyPassword, REDACTED_TEXT);
  assert.equal(output.safe, 'visible');
  assert.equal(output.nested.password, REDACTED_TEXT);
  assert.equal(output.nested.setupKey, REDACTED_TEXT);
  assert.deepEqual(output.nested.list, [1, 'two', { token: REDACTED_TEXT }, false]);
  assert.deepEqual(output.numbers, [0, 1.5]);
  assert.notEqual(output, input);
  assert.equal(input.cookie, 'sessionid=abc');
  assert.equal(input.nested.password, 'pw');
});

test('redactValue：字符串中的 Bearer 凭据、URL、key=value 被脱敏并截断', () => {
  assert.equal(redactValue('Bearer abc.def-ghi_123'), 'Bearer [REDACTED]');
  assert.equal(redactValue('basic dXNlcjpwYXNz'), 'basic [REDACTED]');
  assert.equal(redactValue('see https://u:p@host/p?token=abc&x=1#frag now'), 'see https://host/p?token=[REDACTED]&x=1 now');
  assert.equal(redactValue('password=hunter2 user=bob'), 'password=[REDACTED] user=bob');
  assert.equal(redactValue('setup_key: s3cr3t;ok'), 'setup_key: [REDACTED];ok');
  const long = redactValue('x'.repeat(500));
  assert.equal(long.length, 301);
  assert.equal(long.endsWith('…'), true);
  assert.equal(redactValue({ note: 'x'.repeat(500) }, { maxStringLength: 20 }).note.length, 21);
});

test('redactValue：循环引用、深度、数组与键数量限制', () => {
  const cyclic = { name: 'n' };
  cyclic.self = cyclic;
  cyclic.child = { back: cyclic };
  const redacted = redactValue(cyclic);
  assert.equal(redacted.name, 'n');
  assert.equal(redacted.self, '[Circular]');
  assert.equal(redacted.child.back, '[Circular]');
  assert.equal(JSON.stringify(redacted).includes('Circular'), true);

  const deep = { a: { b: { c: { d: 1 } } } };
  assert.deepEqual(redactValue(deep, { maxDepth: 2 }), { a: { b: '[MaxDepth]' } });
  assert.deepEqual(redactValue(deep, { maxDepth: 0 }), '[MaxDepth]');
  assert.deepEqual(redactValue([1, 2, 3, 4, 5], { maxArrayLength: 3 }), [1, 2, 3, '[TRUNCATED]']);
  assert.deepEqual(redactValue({ a: 1, b: 2, c: 3 }, { maxKeys: 2 }), { a: 1, b: 2, '[TRUNCATED]': 1 });
  const shared = { value: 1 };
  assert.deepEqual(redactValue({ one: shared, two: shared }), { one: { value: 1 }, two: { value: 1 } });
});

test('redactValue：Error / Date / 特殊值与原样标量', () => {
  const error = new Error('token=abc failed');
  error.code = 'NETWORK_ERROR';
  const redactedError = redactValue(error);
  assert.deepEqual(redactedError, { name: 'Error', message: 'token=[REDACTED] failed', code: 'NETWORK_ERROR' });
  assert.equal('stack' in redactedError, false);
  assert.deepEqual(redactValue({ err: new TypeError('bad') }).err, { name: 'TypeError', message: 'bad' });
  assert.equal(redactValue(new Date(0)), '1970-01-01T00:00:00.000Z');
  assert.equal(redactValue({ at: new Date(0) }).at, '1970-01-01T00:00:00.000Z');
  assert.equal(redactValue(new Date('invalid')), 'Invalid Date');
  assert.equal(redactValue(10n), '10');
  assert.equal(redactValue(Symbol('s')), 'Symbol(s)');
  assert.equal(redactValue(() => 1), '[Function]');
  assert.equal(redactValue(null), null);
  assert.equal(redactValue(undefined), undefined);
  assert.equal(redactValue(42), 42);
  assert.equal(redactValue(true), true);
  assert.deepEqual(redactValue({ a: undefined, b: 1 }), { b: 1 });
  assert.deepEqual(redactValue(null), null);
});

test('sanitizeUrl：去 userinfo / 移除 fragment / 脱敏查询参数', () => {
  assert.equal(
    sanitizeUrl('https://user:pass@example.com:8443/a/b?token=abc&x=1&expires=123#access_token=zzz'),
    'https://example.com:8443/a/b?token=[REDACTED]&x=1&expires=[REDACTED]',
  );
  assert.equal(sanitizeUrl('https://example.com/path?a=1#frag'), 'https://example.com/path?a=1');
  assert.equal(sanitizeUrl('https://example.com/path#frag'), 'https://example.com/path');
  assert.equal(sanitizeUrl('https://example.com/path'), 'https://example.com/path');
  assert.equal(sanitizeUrl('http://user@host/'), 'http://host/');
  assert.equal(sanitizeUrl('/relative/path?password=1'), '/relative/path?password=[REDACTED]');
  assert.equal(sanitizeUrl('https://cdn.example.com/a.mp4?X-Amz-Signature=deadbeef&X-Amz-Expires=300&part=1'), 'https://cdn.example.com/a.mp4?X-Amz-Signature=[REDACTED]&X-Amz-Expires=[REDACTED]&part=1');
  assert.equal(sanitizeUrl('https://example.com/?cookie=abc&utm_source=app'), 'https://example.com/?cookie=[REDACTED]&utm_source=app');
  assert.equal(sanitizeUrl('not a url'), 'not a url');
  assert.equal(sanitizeUrl(''), '');
  assert.equal(sanitizeUrl('   '), '');
  assert.equal(sanitizeUrl(null), '');
  assert.equal(sanitizeUrl(123), '');
  assert.equal(sanitizeUrl('C:/Users/a@b/video.mp4'), 'C:/Users/a@b/video.mp4');
  const longUrl = `https://example.com/${'a'.repeat(3000)}?x=1`;
  const truncated = sanitizeUrl(longUrl, { maxLength: 100 });
  assert.equal(truncated.length, 100);
  assert.equal(truncated.endsWith('…'), true);
  assert.equal(truncated.includes('?x=1'), false);
  assert.equal(sanitizeUrl('https://example.com/' + 'a'.repeat(3000)).length, 2048);
});

test('redactText 与 redactValue 的输入健壮性', () => {
  const text = redactText('Authorization: Bearer abc123 cookie=xyz ok=1');
  assert.equal(text.includes('abc123'), false);
  assert.equal(text.includes('xyz'), false);
  assert.equal(text.includes('[REDACTED]'), true);
  assert.equal(text.includes('ok=1'), true);
  assert.equal(redactText(null), '');
  assert.equal(redactText(123), '');
  assert.equal(redactText('x'.repeat(1000)).length, 301);
  // 冻结对象与无原型对象不抛异常
  const frozen = freeze({ token: 'abc', list: freeze([{ password: 'p' }]) });
  assert.deepEqual(redactValue(frozen), { token: '[REDACTED]', list: [{ password: '[REDACTED]' }] });
  const proto = Object.create(null);
  proto.secret = 's';
  proto.ok = 'v';
  assert.deepEqual(redactValue(proto), { secret: '[REDACTED]', ok: 'v' });
  assert.doesNotThrow(() => redactValue({ get boom() { throw new Error('nope'); } }));
});
