import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NAV_ITEMS,
  ROUTE_TITLES,
  parseHash,
  parseQuery,
  searchHref,
  seriesHref,
  watchHref,
} from '../src/router.mjs';

test('NAV_ITEMS 覆盖移动底部导航的四项；ROUTE_TITLES 覆盖全部路由', () => {
  assert.deepEqual(
    NAV_ITEMS.map((item) => item.id),
    ['home', 'search', 'library', 'settings'],
  );
  for (const name of ['home', 'search', 'series', 'watch', 'library', 'settings', 'about', 'notFound']) {
    assert.equal(typeof ROUTE_TITLES[name], 'string');
  }
});

test('parseHash：首页（空 hash、#/、#）', () => {
  for (const hash of ['', '#', '#/', '/']) {
    const route = parseHash(hash);
    assert.equal(route.name, 'home');
    assert.deepEqual(route.params, {});
    assert.deepEqual(route.query, {});
  }
});

test('parseHash：搜索路由与 hash 内 query 解析', () => {
  const route = parseHash('#/search?q=%E7%BA%A2%E6%9E%9C%E7%9F%AD%E5%89%A7&page=2');
  assert.equal(route.name, 'search');
  assert.equal(route.params.q, '红果短剧');
  assert.equal(route.query.page, '2');
  assert.equal(parseHash('#/search').params.q, '');
  assert.equal(parseHash('#/search?q=').params.q, '');
});

test('parseHash：详情 / 播放 / 资料库 / 设置 / 关于', () => {
  assert.deepEqual(parseHash('#/series/abc').params, { id: 'abc' });
  assert.equal(parseHash('#/series/abc').name, 'series');

  const watch = parseHash('#/watch/s1/v2?quality=720p&autoplay=1');
  assert.equal(watch.name, 'watch');
  assert.deepEqual(watch.params, { seriesId: 's1', vid: 'v2' });
  assert.equal(watch.query.quality, '720p');
  assert.equal(watch.query.autoplay, '1');

  assert.equal(parseHash('#/library').name, 'library');
  assert.equal(parseHash('#/settings').name, 'settings');
  assert.equal(parseHash('#/about').name, 'about');
});

test('parseHash：路径段解码与未知路由兜底 404', () => {
  assert.equal(parseHash('#/series/a%20b').params.id, 'a b');
  const bad = parseHash('#/series/a%2Fb');
  assert.equal(bad.name, 'series');
  assert.equal(bad.params.id, 'a/b');

  for (const hash of ['#/unknown', '#/series', '#/series/a/b', '#/watch/s1', '#/watch/s1/v1/extra', '#/library/x']) {
    const route = parseHash(hash);
    assert.equal(route.name, 'notFound', hash);
    assert.equal(typeof route.params.path, 'string');
  }
});

test('parseQuery：忽略原型污染键', () => {
  const query = parseQuery('__proto__=polluted&constructor=x&ok=1');
  assert.equal(query.ok, '1');
  assert.equal(Object.prototype.hasOwnProperty.call(query, '__proto__'), false);
  assert.equal(({}).polluted, undefined);
});

test('href 构造与 parseHash 往返一致，特殊字符被正确编码', () => {
  const search = searchHref('红果 短剧', 2);
  assert.equal(search.startsWith('#/search?'), true);
  const parsedSearch = parseHash(search);
  assert.equal(parsedSearch.params.q, '红果 短剧');
  assert.equal(parsedSearch.query.page, '2');
  assert.equal(searchHref('', 1), '#/search');
  assert.equal(searchHref('  红果  '), '#/search?q=%E7%BA%A2%E6%9E%9C');

  const series = seriesHref('a/b c');
  assert.equal(parseHash(series).params.id, 'a/b c');

  const watch = watchHref('s/1', 'v 2', { quality: '720p', autoplay: true });
  const parsedWatch = parseHash(watch);
  assert.equal(parsedWatch.name, 'watch');
  assert.deepEqual(parsedWatch.params, { seriesId: 's/1', vid: 'v 2' });
  assert.equal(parsedWatch.query.quality, '720p');
  assert.equal(parsedWatch.query.autoplay, '1');
  assert.equal(watchHref('s1', 'v1'), '#/watch/s1/v1');
  assert.equal(watchHref('s1', 'v1', { quality: 'auto' }), '#/watch/s1/v1?quality=auto');
});
