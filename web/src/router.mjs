// 极简 hash 路由（纯函数；不依赖第三方路由库）。
// 支持：
//   #/                       首页
//   #/search?q=<kw>&page=<n> 搜索
//   #/series/:id             详情
//   #/watch/:seriesId/:vid?quality=&autoplay=1  播放
//   #/library                资料库
//   #/settings               设置
//   #/about                  关于
//   其它                     404
// 说明：query 解析在 hash 内部自行完成；# 之后的 `?` 不会被浏览器当作 location.search。

export const NAV_ITEMS = Object.freeze([
  { id: 'home', label: '首页', href: '#/', icon: 'home' },
  { id: 'search', label: '搜索', href: '#/search', icon: 'search' },
  { id: 'library', label: '资料库', href: '#/library', icon: 'library' },
  { id: 'settings', label: '设置', href: '#/settings', icon: 'settings' },
]);

export const ROUTE_TITLES = Object.freeze({
  home: '首页',
  search: '搜索',
  series: '短剧详情',
  watch: '播放',
  library: '资料库',
  settings: '设置',
  about: '关于',
  notFound: '页面不存在',
});

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseQuery(queryString) {
  const query = {};
  if (typeof queryString !== 'string' || !queryString) return query;
  let params;
  try {
    params = new URLSearchParams(queryString);
  } catch {
    return query;
  }
  for (const [key, value] of params.entries()) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    query[key] = value;
  }
  return query;
}

export function parseHash(hash) {
  let raw = typeof hash === 'string' ? hash : '';
  if (raw.startsWith('#')) raw = raw.slice(1);
  if (!raw.startsWith('/')) raw = `/${raw}`;
  const queryIndex = raw.indexOf('?');
  const pathPart = queryIndex >= 0 ? raw.slice(0, queryIndex) : raw;
  const query = parseQuery(queryIndex >= 0 ? raw.slice(queryIndex + 1) : '');
  const segments = pathPart
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(safeDecode);
  const path = pathPart || '/';

  if (segments.length === 0) return { name: 'home', params: {}, query, path };
  const [head, ...rest] = segments;
  if (head === 'search' && rest.length === 0) {
    return { name: 'search', params: { q: typeof query.q === 'string' ? query.q.trim() : '' }, query, path };
  }
  if (head === 'series' && rest.length === 1) return { name: 'series', params: { id: rest[0] }, query, path };
  if (head === 'watch' && rest.length === 2) {
    return { name: 'watch', params: { seriesId: rest[0], vid: rest[1] }, query, path };
  }
  if (head === 'library' && rest.length === 0) return { name: 'library', params: {}, query, path };
  if (head === 'settings' && rest.length === 0) return { name: 'settings', params: {}, query, path };
  if (head === 'about' && rest.length === 0) return { name: 'about', params: {}, query, path };
  return { name: 'notFound', params: { path }, query, path };
}

export function searchHref(keyword, page = 1) {
  const params = new URLSearchParams();
  const q = typeof keyword === 'string' ? keyword.trim() : '';
  if (q) params.set('q', q);
  if (Number.isInteger(page) && page > 1) params.set('page', String(page));
  const queryString = params.toString();
  return queryString ? `#/search?${queryString}` : '#/search';
}

export function seriesHref(id) {
  return `#/series/${encodeURIComponent(String(id ?? '').trim())}`;
}

export function watchHref(seriesId, vid, { quality, autoplay = false } = {}) {
  const params = new URLSearchParams();
  if (typeof quality === 'string' && quality.trim()) params.set('quality', quality.trim());
  if (autoplay) params.set('autoplay', '1');
  const queryString = params.toString();
  const base = `#/watch/${encodeURIComponent(String(seriesId ?? '').trim())}/${encodeURIComponent(String(vid ?? '').trim())}`;
  return queryString ? `${base}?${queryString}` : base;
}

export function libraryHref() {
  return '#/library';
}

export function navigate(hash) {
  if (typeof window === 'undefined') return;
  const target = typeof hash === 'string' && hash.startsWith('#') ? hash : `#${hash || '/'}`;
  if (window.location.hash === target) return;
  window.location.hash = target;
}
