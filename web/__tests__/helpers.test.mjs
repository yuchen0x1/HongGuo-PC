import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSafeHttpUrl, isSafeImageUrl, isSafeMediaUrl } from '../src/platform/web/url-safety.mjs';
import { detectBrowserCapabilities } from '../src/platform/web/capabilities.mjs';
import { resolveTheme, THEME_COLORS } from '../src/theme.mjs';
import { episodeLabel, formatDate, formatDateTime, formatTime } from '../src/format.mjs';

test('isSafeImageUrl / isSafeMediaUrl：只允许 http(s) 与同源根相对路径', () => {
  const allowed = ['https://img.example/a.jpg', 'http://127.0.0.1:8787/a.png', 'https://cdn.example/a.jpg?x=1&y=2', '/covers/a.jpg'];
  for (const url of allowed) {
    assert.equal(isSafeImageUrl(url), true, url);
    assert.equal(isSafeMediaUrl(url), true, url);
  }
  const rejected = [
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:image/png;base64,AAAA',
    'blob:https://x/y',
    '//evil.example/a.jpg',
    'ftp://example.com/a.jpg',
    'file:///C:/a.jpg',
    '',
    '   ',
    null,
    undefined,
    123,
    '/a\nb.jpg',
  ];
  for (const url of rejected) {
    assert.equal(isSafeImageUrl(url), false, String(url));
    assert.equal(isSafeMediaUrl(url), false, String(url));
  }
  assert.equal(isSafeHttpUrl('https://x.example/a'), true);
  assert.equal(isSafeHttpUrl('/relative'), false);
  assert.equal(isSafeHttpUrl('//evil.example/a'), false);
});

test('detectBrowserCapabilities：无 DOM 环境安全返回 false，且不抛出', () => {
  const capabilities = detectBrowserCapabilities();
  assert.equal(typeof capabilities, 'object');
  assert.equal(capabilities.nativeHls, false);
  assert.equal(capabilities.mp4, false);
  assert.equal(capabilities.mediaSource, false);
  assert.equal(capabilities.serviceWorker, false);
  assert.equal(capabilities.notification, false);
});

test('detectBrowserCapabilities：注入 fake document/navigator/window 探测能力', () => {
  const fakeVideo = {
    canPlayType(type) {
      if (type === 'application/vnd.apple.mpegurl') return 'maybe';
      if (type === 'video/mp4') return 'probably';
      return '';
    },
  };
  const store = new Map();
  const fakeStorage = {
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  };
  const capabilities = detectBrowserCapabilities({
    doc: { createElement: (tag) => (tag === 'video' ? fakeVideo : null) },
    nav: { serviceWorker: {}, Notification: function Notification() {} },
    win: { localStorage: fakeStorage, MediaSource: function MediaSource() {} },
  });
  assert.equal(capabilities.nativeHls, true);
  assert.equal(capabilities.mp4, true);
  assert.equal(capabilities.mediaSource, true);
  assert.equal(capabilities.serviceWorker, true);
  assert.equal(capabilities.localStorage, true);
  assert.equal(capabilities.notification, true);

  const blocked = detectBrowserCapabilities({
    doc: null,
    nav: {},
    win: {
      localStorage: {
        setItem: () => {
          throw new Error('SecurityError');
        },
        removeItem: () => {},
      },
    },
  });
  assert.equal(blocked.localStorage, false);
  assert.equal(blocked.nativeHls, false);
  assert.equal(blocked.serviceWorker, false);
});

test('resolveTheme：显式主题优先，system 跟随系统偏好', () => {
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('unknown', true), 'dark');
  assert.equal(THEME_COLORS.light, '#faf9f7');
  assert.equal(THEME_COLORS.dark, '#0a0c11');
});

test('formatTime / formatDateTime / formatDate / episodeLabel', () => {
  assert.equal(formatTime(0), '00:00');
  assert.equal(formatTime(65), '01:05');
  assert.equal(formatTime(3661), '1:01:01');
  assert.equal(formatTime(-5), '00:00');
  assert.equal(formatTime(Number.NaN), '00:00');
  assert.equal(formatDateTime(0), '');
  assert.equal(formatDateTime(Number.NaN), '');
  assert.match(formatDateTime(Date.UTC(2026, 0, 2, 3, 4, 5)), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(formatDate(0), '');
  assert.match(formatDate(Date.UTC(2026, 0, 2)), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(episodeLabel({ vidIndex: 3 }), '第 3 集');
  assert.equal(episodeLabel({ vidIndex: 0, title: '先导片' }), '先导片');
  assert.equal(episodeLabel(null), '剧集');
});
