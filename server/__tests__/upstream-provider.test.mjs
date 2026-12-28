// 上游内容 provider 测试：懒加载失败降级、真实结果映射、错误码与超时/取消（不依赖真实上游网络）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createUpstreamProvider } from '../content/provider.mjs';
import { createUpstreamProvider as createFromUpstreamModule } from '../content/upstream-provider.mjs';
import { isOk, isFailure } from '../../src/core/result.mjs';

const never = () => new Promise(() => {});

test('provider 入口导出与 home：默认返回空 sections，不伪造内容', async () => {
  assert.equal(createUpstreamProvider, createFromUpstreamModule);
  const provider = createUpstreamProvider({ loadModules: () => ({ search: null, hongguo: null }) });
  assert.equal(provider.name, 'upstream');
  assert.deepEqual(provider.capabilities, { search: false, catalog: false, playback: false });
  const home = await provider.home();
  assert.equal(isOk(home), true);
  assert.deepEqual(home.data, { sections: [] });
});

test('模块加载失败时能力全为 false，各方法返回 UPSTREAM_ERROR 信封而不抛出', async () => {
  const provider = createUpstreamProvider({ loadModules: () => { throw new Error('cannot load native'); } });
  assert.deepEqual(provider.capabilities, { search: false, catalog: false, playback: false });

  const search = await provider.search({ query: '测试' });
  assert.equal(isFailure(search), true);
  assert.equal(search.error.code, 'UPSTREAM_ERROR');
  assert.equal(search.error.source, 'upstream');

  const series = await provider.series({ seriesId: '123456' });
  assert.equal(series.ok, false);
  assert.equal(series.error.code, 'UPSTREAM_ERROR');

  const play = await provider.play({ seriesId: '123456', vid: '1001' });
  assert.equal(play.ok, false);
  assert.equal(play.error.code, 'UPSTREAM_ERROR');

  const emptyQuery = await provider.search({ query: '   ' });
  assert.deepEqual(emptyQuery, { ok: true, data: { items: [], page: 1, pageSize: 20, hasMore: false } });
});

test('capabilities 按实际可调用的导出函数计算（部分模块可用）', () => {
  const onlySearch = createUpstreamProvider({
    loadModules: () => ({ search: { searchHongguo: () => {} }, hongguo: null }),
  });
  assert.deepEqual(onlySearch.capabilities, { search: true, catalog: false, playback: false });
  const onlyHongguo = createUpstreamProvider({
    loadModules: () => ({ search: null, hongguo: { fetchEpisodeList: () => {}, fetchPlayUrlSingle: () => {} } }),
  });
  assert.deepEqual(onlyHongguo.capabilities, { search: false, catalog: true, playback: true });
});

test('search：真实结果映射为 Series 形状并保留分页信息', async () => {
  const calls = [];
  const provider = createUpstreamProvider({
    loadModules: () => ({
      search: {
        searchHongguo: async (keyword, options) => {
          calls.push({ keyword, options });
          return {
            results: [
              { series_id: '1234567890123456789', series_title: '示例短剧', cover: 'https://cover.example/a.jpg', episode_count: 77, tags: ['爱情'], description: '剧情简介' },
              { series_id: 7654321, series_title: '数字编号', cover: '', episode_count: '12', description: '' },
            ],
            total: 2, totalPages: 1, page: 2, hasMore: true, keyword,
          };
        },
      },
      hongguo: null,
    }),
  });
  const result = await provider.search({ query: '  关键词  ', page: 2 });
  assert.equal(isOk(result), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].keyword, '关键词');
  assert.equal(calls[0].options.page, 2);
  assert.equal(typeof calls[0].options.timeout, 'number');
  assert.equal(calls[0].options.retries, 1);
  assert.deepEqual(result.data, {
    items: [
      {
        seriesId: '1234567890123456789', title: '示例短剧', coverUrl: 'https://cover.example/a.jpg', summary: '剧情简介',
        totalEpisodes: 77, sourceIds: ['upstream'], updatedAt: 0,
      },
      {
        seriesId: '7654321', title: '数字编号', coverUrl: '', summary: '',
        totalEpisodes: 12, sourceIds: ['upstream'], updatedAt: 0,
      },
    ],
    page: 2, pageSize: 20, hasMore: true,
  });
});

test('search：超时/输入/上游异常映射到对应信封，错误消息脱敏', async () => {
  const make = (impl) => createUpstreamProvider({
    loadModules: () => ({ search: { searchHongguo: impl }, hongguo: null }),
  });

  const timeout = await make(async () => { const error = new Error('搜索超时，请稍后重试'); error.kind = 'timeout'; throw error; })
    .search({ query: 'abc' });
  assert.equal(timeout.ok, false);
  assert.equal(timeout.error.code, 'TIMEOUT');

  const input = await make(async () => { const error = new Error('请输入 1 至 200 字的搜索词'); error.kind = 'input'; throw error; })
    .search({ query: 'abc' });
  assert.equal(input.ok, false);
  assert.equal(input.error.code, 'VALIDATION_ERROR');

  const upstream = await make(async () => { throw new Error('搜索服务暂不可用 https://api.example/search?sig=SECRET_SIG'); })
    .search({ query: 'abc' });
  assert.equal(upstream.ok, false);
  assert.equal(upstream.error.code, 'UPSTREAM_ERROR');
  assert.equal(upstream.error.retryable, true);
  assert.ok(!JSON.stringify(upstream).includes('SECRET_SIG'));
  assert.ok(upstream.error.message.includes('[链接已隐藏]'));
});

test('series：分集映射、排序、字段缺省与错误码', async () => {
  const calls = [];
  const provider = createUpstreamProvider({
    loadModules: () => ({
      search: null,
      hongguo: {
        fetchEpisodeList: async (id, options) => {
          calls.push({ id, options });
          if (id === '999999') return { series_id: id, series_title: '无分集', episodes: [] };
          return {
            series_id: id, series_title: '示例剧', cover: 'https://cover.example/b.jpg', description: '简介', total: 3,
            episodes: [
              { vid: '1002', vid_index: 2, title: '第二集' },
              { vid: '1001', vid_index: 1, title: '' },
              { vid: 'badvid', vid_index: 9, title: '无效' },
              { vid: '1001', vid_index: 1, title: '重复' },
            ],
          };
        },
        fetchPlayUrlSingle: async () => ({ url: null, code: 'SOURCE_UNAVAILABLE', error: 'x' }),
      },
    }),
  });

  const result = await provider.series({ seriesId: '123456' });
  assert.equal(isOk(result), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, '123456');
  assert.equal(calls[0].options.signal instanceof AbortSignal, true);
  assert.equal(typeof calls[0].options.deadline, 'number');
  assert.deepEqual(result.data.series, {
    seriesId: '123456', title: '示例剧', coverUrl: 'https://cover.example/b.jpg', summary: '简介',
    totalEpisodes: 3, sourceIds: ['upstream'], updatedAt: 0,
  });
  assert.deepEqual(result.data.episodes, [
    { seriesId: '123456', vid: '1001', vidIndex: 1, title: '', durationSec: 0, access: '', sourceId: 'upstream' },
    { seriesId: '123456', vid: '1002', vidIndex: 2, title: '第二集', durationSec: 0, access: '', sourceId: 'upstream' },
  ]);

  const empty = await provider.series({ seriesId: '999999' });
  assert.equal(empty.ok, false);
  assert.equal(empty.error.code, 'NOT_FOUND');

  const before = calls.length;
  const invalid = await provider.series({ seriesId: 'not-a-number' });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, 'NOT_FOUND');
  assert.equal(calls.length, before, '非法剧集 ID 不应触发上游请求');
});

test('series：上游超时/异常映射为 TIMEOUT / UPSTREAM_ERROR', async () => {
  const provider = createUpstreamProvider({
    loadModules: () => ({
      search: null,
      hongguo: {
        fetchEpisodeList: async (id) => {
          if (id === '111111') throw new Error('加载超时或连接中断');
          if (id === '222222') throw new Error('获取分集失败：官网数据源（HTTP 444）');
          if (id === '333333') return never();
          return {};
        },
        fetchPlayUrlSingle: async () => ({ url: null }),
      },
    }),
    timeouts: { series: 80 },
  });
  const timeout = await provider.series({ seriesId: '111111' });
  assert.equal(timeout.ok, false);
  assert.equal(timeout.error.code, 'TIMEOUT');

  const upstream = await provider.series({ seriesId: '222222' });
  assert.equal(upstream.ok, false);
  assert.equal(upstream.error.code, 'UPSTREAM_ERROR');

  const startedAt = Date.now();
  const hung = await provider.series({ seriesId: '333333' });
  assert.equal(hung.ok, false);
  assert.equal(hung.error.code, 'TIMEOUT');
  assert.ok(Date.now() - startedAt < 2000, 'provider 自身超时应及时返回');
});

test('play：返回 sources 形状（type/quality 归一、去重、不泄露内部字段）', async () => {
  const calls = [];
  const signedUrl = 'https://media.example/v/1001.mp4?sign=SECRET_SIG';
  const provider = createUpstreamProvider({
    loadModules: () => ({
      search: null,
      hongguo: {
        fetchEpisodeList: async () => ({}),
        fetchPlayUrlSingle: async (vid, sid, options) => {
          calls.push({ vid, sid, options });
          return {
            url: signedUrl, format: 'mp4', quality: '720p', source: 'web', contentKey: 'KEY_SECRET', userAgent: 'UA-SECRET',
            variants: [
              { url: signedUrl, format: 'mp4', quality: '720p' },
              { url: 'https://media.example/v/1001-hd.m3u8', format: 'hls', quality: '1080p', contentKey: 'KEY_SECRET' },
              { url: 'javascript:alert(1)', format: 'mp4', quality: '720p' },
            ],
          };
        },
      },
    }),
  });

  const result = await provider.play({ seriesId: '123456', vid: '1001', quality: '720p' });
  assert.equal(isOk(result), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].vid, '1001');
  assert.equal(calls[0].sid, '123456');
  assert.equal(calls[0].options.quality, '720p');
  assert.equal(calls[0].options.signal instanceof AbortSignal, true);
  assert.deepEqual(result.data, {
    seriesId: '123456', vid: '1001',
    sources: [
      { url: signedUrl, type: 'mp4', quality: '720p' },
      { url: 'https://media.example/v/1001-hd.m3u8', type: 'hls', quality: '1080p' },
    ],
  });
  const text = JSON.stringify(result);
  assert.ok(!text.includes('KEY_SECRET'));
  assert.ok(!text.includes('UA_SECRET'));
  assert.ok(!text.includes('UA-SECRET'));

  const auto = await provider.play({ seriesId: '123456', vid: '1001' });
  assert.equal(auto.ok, true);
  assert.equal(calls[1].options.quality, 'auto');
});

test('play：参数校验与上游失败码映射', async () => {
  let playCalls = 0;
  let nextResult = { url: null, code: 'SOURCE_UNAVAILABLE', error: '当前内容暂时无法播放，请稍后重试。' };
  let nextError = null;
  const provider = createUpstreamProvider({
    loadModules: () => ({
      search: null,
      hongguo: {
        fetchEpisodeList: async () => ({}),
        fetchPlayUrlSingle: async () => {
          playCalls += 1;
          if (nextError) throw nextError;
          return nextResult;
        },
      },
    }),
  });

  const invalidQuality = await provider.play({ seriesId: '123456', vid: '1001', quality: '480p' });
  assert.equal(invalidQuality.ok, false);
  assert.equal(invalidQuality.error.code, 'VALIDATION_ERROR');
  const invalidVid = await provider.play({ seriesId: '123456', vid: 'v_abc' });
  assert.equal(invalidVid.ok, false);
  assert.equal(invalidVid.error.code, 'VALIDATION_ERROR');
  const hemaVid = await provider.play({ seriesId: '123456', vid: 'hema:1001' });
  assert.equal(hemaVid.ok, false);
  assert.equal(hemaVid.error.code, 'UNSUPPORTED');
  const customSeries = await provider.play({ seriesId: 'custom:123', vid: '1001' });
  assert.equal(customSeries.ok, false);
  assert.equal(customSeries.error.code, 'UNSUPPORTED');
  const badSeries = await provider.play({ seriesId: 'abc', vid: '1001' });
  assert.equal(badSeries.ok, false);
  assert.equal(badSeries.error.code, 'NOT_FOUND');
  assert.equal(playCalls, 0, '参数校验失败不应调用上游播放接口');

  const cases = [
    [{ url: null, code: 'QUALITY_UNAVAILABLE', error: '未取得满足 1080p 的片源' }, 'QUALITY_UNAVAILABLE'],
    [{ url: null, code: 'DRM_UNSUPPORTED', error: '受保护内容无法播放' }, 'UNSUPPORTED'],
    [{ url: null, code: 'BYTEVC2_UNSUPPORTED', error: '仅提供 ByteVC2' }, 'UNSUPPORTED'],
    [{ url: null, code: 'NO_COMPATIBLE_SOURCE' }, 'UNSUPPORTED'],
    [{ url: null, code: 'HTTP_404', error: '未找到该集' }, 'NOT_FOUND'],
    [{ url: null, code: 'TIMEOUT', error: '请求超时' }, 'TIMEOUT'],
    [{ url: null, code: 'SOURCE_UNAVAILABLE' }, 'UPSTREAM_ERROR'],
    [{ url: null }, 'UPSTREAM_ERROR'],
    [{ url: 'javascript:alert(1)' }, 'UPSTREAM_ERROR'],
    [{ url: null, code: 'SOURCE_UNAVAILABLE', error: '失败 https://cdn.example/v.mp4?sign=SECRET_PLAY' }, 'UPSTREAM_ERROR'],
  ];
  for (const [raw, expectedCode] of cases) {
    nextResult = raw;
    const result = await provider.play({ seriesId: '123456', vid: '1001' });
    assert.equal(result.ok, false, JSON.stringify(raw));
    assert.equal(result.error.code, expectedCode, JSON.stringify(raw));
    assert.ok(!JSON.stringify(result).includes('SECRET_PLAY'));
  }

  nextResult = null;
  nextError = new Error('上游抛出 https://cdn.example/v?sign=SECRET_THROW');
  const thrown = await provider.play({ seriesId: '123456', vid: '1001' });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.error.code, 'UPSTREAM_ERROR');
  assert.ok(!JSON.stringify(thrown).includes('SECRET_THROW'));
  assert.ok(thrown.error.message.includes('[链接已隐藏]'));
});

test('play：provider 自身超时与外部取消分别返回 TIMEOUT / CANCELLED', async () => {
  const hungProvider = createUpstreamProvider({
    loadModules: () => ({
      search: null,
      hongguo: { fetchEpisodeList: async () => ({}), fetchPlayUrlSingle: never },
    }),
    timeouts: { play: 80 },
  });
  const startedAt = Date.now();
  const timedOut = await hungProvider.play({ seriesId: '123456', vid: '1001' });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.error.code, 'TIMEOUT');
  assert.ok(Date.now() - startedAt < 2000);

  const controller = new AbortController();
  setTimeout(() => controller.abort('client'), 20);
  const cancelledResult = await hungProvider.play({ seriesId: '123456', vid: '1001', signal: controller.signal });
  assert.equal(cancelledResult.ok, false);
  assert.equal(cancelledResult.error.code, 'CANCELLED');

  const preAborted = new AbortController();
  preAborted.abort('client');
  const pre = await hungProvider.search({ query: 'abc', signal: preAborted.signal });
  assert.equal(pre.ok, false);
  assert.equal(pre.error.code, 'CANCELLED');
});
