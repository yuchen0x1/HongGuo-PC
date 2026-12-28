import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWebServices, classifySource, selectPlaybackSource } from '../src/services.mjs';
import { ok, fail } from '../../src/core/result.mjs';

function createFakeApi(handler) {
  const calls = [];
  return {
    calls,
    async get(path, options = {}) {
      calls.push({ path, query: options.query, hasSignal: Boolean(options.signal) });
      return handler(path, options);
    },
  };
}

function makeServices(handler, settingsState) {
  const api = createFakeApi(handler);
  const settings = { getSnapshot: () => settingsState || { playback: { defaultQuality: 'auto', autoNext: true } } };
  const services = createWebServices({ api, library: {}, settings, progress: {} });
  return { api, services };
}

// ---------------------------------------------------------------------------
// selectPlaybackSource / classifySource
// ---------------------------------------------------------------------------

test('classifySource：hls / mp4 / other 与未知类型按后缀推断', () => {
  assert.equal(classifySource({ type: 'hls', url: 'https://x/a' }), 'hls');
  assert.equal(classifySource({ type: 'mp4', url: 'https://x/a' }), 'mp4');
  assert.equal(classifySource({ type: 'other', url: 'https://x/a.mp4' }), 'other');
  assert.equal(classifySource({ type: '', url: 'https://x/a.m3u8?sign=1' }), 'hls');
  assert.equal(classifySource({ url: '/media/a.mp4' }), 'mp4');
  assert.equal(classifySource({ url: 'https://x/stream' }), 'other');
  assert.equal(classifySource({ type: 'application/vnd.apple.mpegurl', url: 'https://x/live' }), 'hls');
});

test('selectPlaybackSource：MP4 直接播放，优先于 HLS', () => {
  const mp4 = { url: 'https://cdn.example/a.mp4?sig=1', type: 'mp4', quality: '720p' };
  const hls = { url: 'https://cdn.example/a.m3u8?sig=2', type: 'hls', quality: '720p' };
  const result = selectPlaybackSource([hls, mp4], { canPlayNativeHls: false });
  assert.equal(result.mode, 'direct');
  assert.equal(result.kind, 'mp4');
  assert.equal(result.source, mp4);
  assert.equal(result.reason, '');

  const relative = selectPlaybackSource([{ url: '/media/a.mp4', type: 'mp4' }]);
  assert.equal(relative.mode, 'direct');
});

test('selectPlaybackSource：HLS 仅在支持原生 HLS 时直接交给 video，否则明确不支持', () => {
  const hls = { url: 'https://cdn.example/a.m3u8?sig=2', type: 'hls', quality: 'auto' };
  const unsupported = selectPlaybackSource([hls], { canPlayNativeHls: false });
  assert.deepEqual(unsupported, { mode: 'unsupported', kind: 'hls', source: null, reason: 'HLS_UNSUPPORTED' });

  const supported = selectPlaybackSource([hls], { canPlayNativeHls: true });
  assert.equal(supported.mode, 'direct');
  assert.equal(supported.kind, 'hls');
  assert.equal(supported.source, hls);
});

test('selectPlaybackSource：other / 无源 / 非安全地址 不会返回可播放 source', () => {
  const other = selectPlaybackSource([{ url: 'https://cdn.example/secret', type: 'other' }], { canPlayNativeHls: true });
  assert.deepEqual(other, { mode: 'unsupported', kind: 'other', source: null, reason: 'SOURCE_UNSUPPORTED' });

  const none = selectPlaybackSource([], { canPlayNativeHls: true });
  assert.deepEqual(none, { mode: 'unsupported', kind: 'none', source: null, reason: 'NO_SOURCE' });

  const unsafe = selectPlaybackSource(
    [
      { url: 'javascript:alert(1)', type: 'mp4' },
      { url: 'data:video/mp4;base64,AAAA', type: 'mp4' },
      { url: '//evil.example/a.mp4', type: 'mp4' },
    ],
    { canPlayNativeHls: true },
  );
  assert.equal(unsafe.mode, 'unsupported');
  assert.equal(unsafe.source, null);
  assert.equal(unsafe.reason, 'NO_SOURCE');

  assert.equal(selectPlaybackSource(null).reason, 'NO_SOURCE');
});

// ---------------------------------------------------------------------------
// 服务方法
// ---------------------------------------------------------------------------

test('home：归一化 sections/items，过滤空 section，不改写空内容架', async () => {
  const { services } = makeServices(() =>
    ok({
      sections: [
        {
          id: 'hot',
          title: '热门短剧',
          items: [{ series_id: 's1', title: ' 一部短剧 ', cover_url: 'https://img.example/a.jpg', total_episodes: '12', unknown: 'x' }],
        },
        { id: 'empty', title: '空架', items: [] },
        { items: [{ title: '缺少 ID 的条目' }] },
      ],
    }),
  );
  const result = await services.home();
  assert.equal(result.ok, true);
  assert.equal(result.data.sections.length, 2);
  assert.equal(result.data.sections[0].items[0].seriesId, 's1');
  assert.equal(result.data.sections[0].items[0].title, '一部短剧');
  assert.equal(result.data.sections[0].items[0].totalEpisodes, 12);
  assert.equal('unknown' in result.data.sections[0].items[0], false);
  assert.deepEqual(result.data.sections[1], { id: 'empty', title: '空架', items: [] });

  const emptyServices = makeServices(() => ok({ sections: [] })).services;
  const empty = await emptyServices.home();
  assert.deepEqual(empty, { ok: true, data: { sections: [] } });
});

test('search：空关键词不发请求；关键词 trim 后带 page 查询并归一化结果', async () => {
  const { services, api } = makeServices((path, options) => {
    assert.equal(path, '/search');
    assert.deepEqual(options.query, { q: '红果', page: 2 });
    return ok({ items: [{ seriesId: 's1', title: '红果短剧', coverUrl: 'https://img/a.jpg' }], page: 2, pageSize: 20, hasMore: true });
  });
  const empty = await services.search('   ', 1);
  assert.deepEqual(empty, { ok: true, data: { items: [], page: 1, pageSize: 20, hasMore: false } });
  assert.equal(api.calls.length, 0);

  const result = await services.search('  红果  ', 2);
  assert.equal(api.calls.length, 1);
  assert.equal(result.ok, true);
  assert.equal(result.data.items.length, 1);
  assert.equal(result.data.items[0].seriesId, 's1');
  assert.equal(result.data.page, 2);
  assert.equal(result.data.hasMore, true);
  assert.equal(result.data.pageSize, 20);
});

test('series：编码路径参数、按 vidIndex 排序剧集、归一化字段', async () => {
  const { services, api } = makeServices((path) =>
    ok({
      series: { series_id: 's/1', title: '测试剧', cover_url: 'https://img.example/a.jpg', summary: '简介' },
      episodes: [
        { vid: 'v3', vid_index: 3, title: '第三集', duration_sec: 90 },
        { vid: 'v1', vid_index: 1, title: '第一集', duration_sec: 60 },
        { vid: 'v2', vid_index: 2 },
        { vid: '' },
      ],
    }),
  );
  const result = await services.series(' s/1 ');
  assert.equal(api.calls[0].path, '/series/s%2F1');
  assert.equal(result.ok, true);
  assert.equal(result.data.series.seriesId, 's/1');
  assert.equal(result.data.series.title, '测试剧');
  assert.deepEqual(
    result.data.episodes.map((episode) => episode.vid),
    ['v1', 'v2', 'v3'],
  );
  assert.equal(result.data.episodes[0].access, 'unknown');
  assert.equal(result.data.episodes[0].durationSec, 60);

  const noId = await services.series('   ');
  assert.equal(noId.ok, false);
  assert.equal(noId.error.code, 'VALIDATION_ERROR');
});

test('play：默认清晰度来自 settings；显式清晰度优先；过滤不安全源、保留排序与 expiresAt', async () => {
  let captured = null;
  const { services } = makeServices(
    (path, options) => {
      captured = { path, query: options.query };
      return ok({
        seriesId: 's1',
        vid: 'v2',
        expiresAt: 1700000000000,
        sources: [
          { url: 'https://cdn.example/v2.m3u8?sig=secret', type: 'hls', quality: '720p', extra: 'drop' },
          { url: 'javascript:alert(1)', type: 'mp4', quality: '720p' },
          { url: '/media/v2.mp4', type: 'mp4', quality: '720p', label: '线路 A' },
          { url: 'https://cdn.example/x', type: 'weird', quality: '' },
          { url: '', type: 'mp4' },
        ],
      });
    },
    { playback: { defaultQuality: '720p', autoNext: true } },
  );

  const result = await services.play('s1', 'v2');
  assert.equal(captured.path, '/series/s1/play');
  assert.deepEqual(captured.query, { vid: 'v2', quality: '720p' });
  assert.equal(result.ok, true);
  assert.equal(result.data.seriesId, 's1');
  assert.equal(result.data.vid, 'v2');
  assert.equal(result.data.expiresAt, 1700000000000);
  assert.equal(result.data.sources.length, 3);
  assert.deepEqual(result.data.sources[0], { url: 'https://cdn.example/v2.m3u8?sig=secret', type: 'hls', quality: '720p', label: '' });
  assert.deepEqual(result.data.sources[1], { url: '/media/v2.mp4', type: 'mp4', quality: '720p', label: '线路 A' });
  assert.equal(result.data.sources[2].type, 'other');
  assert.equal(result.data.sources[2].quality, '720p');

  const explicit = await services.play('s1', 'v2', '1080p');
  assert.equal(explicit.ok, true);
  assert.deepEqual(captured.query, { vid: 'v2', quality: '1080p' });

  const missing = await services.play('', 'v2');
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, 'VALIDATION_ERROR');
});

test('health：归一化服务信息与能力', async () => {
  const { services, api } = makeServices(() =>
    ok({ status: 'ok', name: 'hongguo-server', version: '6.56.0', protocol: { core: '1.0', sync: '1.0' }, capabilities: { search: true, catalog: true, playback: true, sync: true, serverDownloads: false } }),
  );
  const result = await services.health();
  assert.equal(api.calls[0].path, '/health');
  assert.deepEqual(result, {
    ok: true,
    data: {
      status: 'ok',
      name: 'hongguo-server',
      version: '6.56.0',
      protocol: { core: '1.0', sync: '1.0' },
      capabilities: { search: true, catalog: true, playback: true, sync: true, serverDownloads: false },
    },
  });
});

test('失败信封原样透传；api.get 抛错 / 返回非法值时不向外抛出', async () => {
  const upstream = makeServices(() => fail('UPSTREAM_ERROR', '上游不可用')).services;
  const r1 = await upstream.search('红果');
  assert.equal(r1.ok, false);
  assert.equal(r1.error.code, 'UPSTREAM_ERROR');

  const throwing = makeServices(() => {
    throw new Error('boom https://secret.example/x?sig=1');
  }).services;
  const r2 = await throwing.home();
  assert.equal(r2.ok, false);
  assert.equal(r2.error.code, 'INTERNAL');
  assert.doesNotMatch(r2.error.message, /sig=1|secret\.example/);

  const garbage = makeServices(() => null).services;
  const r3 = await garbage.health();
  assert.equal(r3.ok, false);
  assert.equal(r3.error.code, 'INTERNAL');
});

test('createWebServices 缺少 api.get 时抛 TypeError', () => {
  assert.throws(() => createWebServices({}), TypeError);
});
