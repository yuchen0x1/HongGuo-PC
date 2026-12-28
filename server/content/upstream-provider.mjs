// 服务端内容 provider（上游）：把桌面端 src/native/hongguo*.js 懒加载后适配为
// 无头服务的 provider 契约。原生模块可能依赖 axios/Electron 环境，因此绝不在模块
// 顶层 require；任何加载、上游或超时错误都映射为 AppResult 失败信封，不向调用方抛出。
//
// 契约：
//   { name, capabilities: { search, catalog, playback },
//     home({ signal }) -> AppResult<{ sections }>,
//     search({ query, page, signal }) -> AppResult<{ items: Series[], page, pageSize, hasMore }>,
//     series({ seriesId, signal }) -> AppResult<{ series: Series, episodes: Episode[] }>,
//     play({ seriesId, vid, quality, signal }) -> AppResult<{ seriesId, vid, sources: [{ url, type, quality, label? }] }> }
import { createRequire } from 'node:module';
import { ok, fail, cancelled, toFailure } from '../../src/core/result.mjs';

const PROVIDER_NAME = 'upstream';
const SOURCE_ID = 'upstream';
const PAGE_SIZE = 20;
const MAX_KEYWORD_LENGTH = 200;
const MAX_PAGE = 50;
const VALID_QUALITIES = new Set(['auto', '1080p', '720p']);
const UNSUPPORTED_PLAY_CODES = new Set([
  'DRM_UNSUPPORTED',
  'BYTEVC2_UNSUPPORTED',
  'UNSUPPORTED_MEDIA_FORMAT',
  'NO_COMPATIBLE_SOURCE',
  'SOURCE_REMOVED',
  'PREVIEW_ONLY',
  'WEB_EPISODE_UNAVAILABLE',
]);
const NOT_FOUND_PLAY_CODES = new Set(['HTTP_404', 'HTTP_410', 'NOT_FOUND']);

export const DEFAULT_TIMEOUTS = Object.freeze({ search: 12000, series: 25000, play: 28000 });

function defaultLoadModules() {
  const require = createRequire(import.meta.url);
  const loaded = { search: null, hongguo: null };
  try { loaded.search = require('../../src/native/hongguo-search.js'); } catch { loaded.search = null; }
  try { loaded.hongguo = require('../../src/native/hongguo.js'); } catch { loaded.hongguo = null; }
  return loaded;
}

function loadModulesSafely(loader) {
  try {
    const loaded = typeof loader === 'function' ? loader() : defaultLoadModules();
    if (!loaded || typeof loaded !== 'object') return { search: null, hongguo: null };
    return { search: loaded.search || null, hongguo: loaded.hongguo || null };
  } catch {
    return { search: null, hongguo: null };
  }
}

function abortError() {
  const error = new Error('操作已取消');
  error.name = 'AbortError';
  error.code = 'ABORT_ERR';
  return error;
}

function raceSignal(value, signal) {
  if (!signal) return Promise.resolve(value);
  if (signal.aborted) {
    Promise.resolve(value).catch(() => {});
    return Promise.reject(abortError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(value).then(
      result => { signal.removeEventListener('abort', onAbort); resolve(result); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

// 单次上游调用的超时与外部取消作用域；区分“本层超时”与“调用方取消/应用层超时”。
function createCallScope(externalSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const budget = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 1;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort('timeout');
  }, budget);
  const onExternalAbort = () => controller.abort(externalSignal.reason ?? 'aborted');
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason ?? 'aborted');
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  return {
    signal: controller.signal,
    failure() {
      if (timedOut || externalSignal?.reason === 'timeout') {
        return fail('TIMEOUT', '上游请求超时，请稍后重试', { source: SOURCE_ID });
      }
      if (externalSignal?.aborted) return cancelled();
      return null;
    },
    dispose() {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

function asString(value) {
  return typeof value === 'string' ? value : '';
}

// 上游偶有数字型 ID；仅接受安全整数并转为字符串，避免精度丢失或编造。
function asIdString(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return '';
}

function asCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function isFrameAbort(error) {
  const name = error?.name || '';
  const code = error?.code || '';
  return name === 'AbortError' || code === 'ABORT_ERR' || code === 'ERR_CANCELED' || code === 'CANCELLED';
}

// 把上游/加载异常映射为失败信封；不暴露堆栈，URL 由 toFailure/fail 统一脱敏。
function classifyUpstreamError(error, fallbackCode = 'UPSTREAM_ERROR') {
  if (isFrameAbort(error)) return cancelled();
  const code = typeof error?.code === 'string' ? error.code : '';
  const message = typeof error?.message === 'string' ? error.message : '';
  const status = Number(error?.status ?? error?.httpStatus ?? error?.response?.status);
  let target = fallbackCode;
  if (error?.kind === 'input') target = 'VALIDATION_ERROR';
  else if (error?.kind === 'timeout' || code === 'TIMEOUT' || code === 'ETIMEDOUT' || code === 'ECONNABORTED' || /超时|timeout/i.test(message)) target = 'TIMEOUT';
  else if (status === 404 || status === 410 || NOT_FOUND_PLAY_CODES.has(code)) target = 'NOT_FOUND';
  return toFailure(error, { code: target, source: SOURCE_ID });
}

function safeHttpUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function mediaTypeOf(format, parsedUrl) {
  const declared = asString(format).toLowerCase();
  if (declared === 'hls' || declared === 'm3u8') return 'hls';
  if (declared === 'mp4') return 'mp4';
  if (/\.m3u8$/i.test(parsedUrl.pathname)) return 'hls';
  if (/\.mp4$/i.test(parsedUrl.pathname)) return 'mp4';
  return 'other';
}

function mapSearchItem(raw) {
  return {
    seriesId: asIdString(raw?.series_id),
    title: asString(raw?.series_title),
    coverUrl: asString(raw?.cover),
    summary: asString(raw?.description),
    totalEpisodes: asCount(raw?.episode_count),
    sourceIds: [SOURCE_ID],
    updatedAt: 0,
  };
}

function mapSeriesDetail(raw, requestedId) {
  if (!raw || typeof raw !== 'object') return null;
  const rawEpisodes = Array.isArray(raw.episodes) ? raw.episodes : [];
  const episodes = [];
  const seen = new Set();
  rawEpisodes.forEach((item, position) => {
    const vid = asIdString(item?.vid);
    if (!/^\d{1,30}$/.test(vid) || seen.has(vid)) return;
    seen.add(vid);
    const rawIndex = Number(item?.vid_index);
    const vidIndex = Number.isFinite(rawIndex) && rawIndex > 0 ? Math.floor(rawIndex) : position + 1;
    episodes.push({
      seriesId: requestedId,
      vid,
      vidIndex,
      title: asString(item?.title),
      durationSec: 0,
      access: '',
      sourceId: SOURCE_ID,
    });
  });
  if (!episodes.length) return null;
  episodes.sort((a, b) => a.vidIndex - b.vidIndex || (a.vid < b.vid ? -1 : a.vid > b.vid ? 1 : 0));
  return {
    series: {
      seriesId: requestedId,
      title: asString(raw.series_title),
      coverUrl: asString(raw.cover),
      summary: asString(raw.description),
      totalEpisodes: Math.max(episodes.length, asCount(raw.total)),
      sourceIds: [SOURCE_ID],
      updatedAt: 0,
    },
    episodes,
  };
}

function mapPlayResult(raw, { seriesId, vid, quality }) {
  if (!raw || typeof raw !== 'object') return fail('UPSTREAM_ERROR', '上游未返回播放信息', { source: SOURCE_ID });
  if (typeof raw.url !== 'string' || !raw.url) {
    const upstreamCode = asString(raw.code);
    const message = asString(raw.error);
    if (upstreamCode === 'TIMEOUT') return fail('TIMEOUT', message || '获取播放地址超时，请稍后重试', { source: SOURCE_ID });
    if (upstreamCode === 'QUALITY_UNAVAILABLE') return fail('QUALITY_UNAVAILABLE', message || '所选清晰度暂不可用', { source: SOURCE_ID });
    if (UNSUPPORTED_PLAY_CODES.has(upstreamCode)) return fail('UNSUPPORTED', message || '当前内容暂不支持在服务端播放', { source: SOURCE_ID });
    if (NOT_FOUND_PLAY_CODES.has(upstreamCode)) return fail('NOT_FOUND', message || '未找到该分集的播放信息', { source: SOURCE_ID });
    return fail('UPSTREAM_ERROR', message || '暂未取得可用的播放地址', { source: SOURCE_ID });
  }
  const sources = [];
  const seen = new Set();
  const pushSource = (item, fallbackQuality) => {
    if (!item || typeof item !== 'object') return;
    const url = asString(item.url);
    if (!url || seen.has(url)) return;
    const parsed = safeHttpUrl(url);
    if (!parsed) return;
    seen.add(url);
    const sourceQuality = asString(item.quality) || fallbackQuality || quality;
    const label = asString(item.label);
    sources.push({
      url: parsed.href,
      type: mediaTypeOf(item.format, parsed),
      quality: sourceQuality,
      ...(label ? { label } : {}),
    });
  };
  pushSource(raw, quality);
  if (Array.isArray(raw.variants)) {
    for (const variant of raw.variants) pushSource(variant, quality);
  }
  if (!sources.length) return fail('UPSTREAM_ERROR', '上游返回的播放地址无效', { source: SOURCE_ID });
  return ok({ seriesId, vid, sources });
}

export function createUpstreamProvider(options = {}) {
  const timeoutOverrides = options.timeouts && typeof options.timeouts === 'object' ? options.timeouts : {};
  const timeouts = {
    search: Number(timeoutOverrides.search) > 0 ? Number(timeoutOverrides.search) : DEFAULT_TIMEOUTS.search,
    series: Number(timeoutOverrides.series) > 0 ? Number(timeoutOverrides.series) : DEFAULT_TIMEOUTS.series,
    play: Number(timeoutOverrides.play) > 0 ? Number(timeoutOverrides.play) : DEFAULT_TIMEOUTS.play,
  };
  // 创建时只尝试加载模块（不访问网络），能力反映实际可调用的导出函数。
  const modules = loadModulesSafely(options.loadModules);
  const capabilities = Object.freeze({
    search: typeof modules.search?.searchHongguo === 'function',
    catalog: typeof modules.hongguo?.fetchEpisodeList === 'function',
    playback: typeof modules.hongguo?.fetchPlayUrlSingle === 'function',
  });

  async function home({ signal } = {}) {
    if (signal?.aborted) return cancelled();
    // 上游没有可靠的首页/榜单数据源；不伪造内容，返回空分区。
    return ok({ sections: [] });
  }

  async function search({ query, page = 1, signal } = {}) {
    if (signal?.aborted) return cancelled();
    const keyword = typeof query === 'string' ? query.trim() : '';
    if (!keyword) return ok({ items: [], page: 1, pageSize: PAGE_SIZE, hasMore: false });
    if (keyword.length > MAX_KEYWORD_LENGTH) {
      return fail('VALIDATION_ERROR', `搜索词长度需在 1 至 ${MAX_KEYWORD_LENGTH} 字之间`, { source: SOURCE_ID });
    }
    const numericPage = Number(page);
    const currentPage = Number.isInteger(numericPage) && numericPage >= 1 ? Math.min(numericPage, MAX_PAGE) : 1;
    if (!capabilities.search) return fail('UPSTREAM_ERROR', '上游搜索模块不可用', { source: SOURCE_ID });
    const scope = createCallScope(signal, timeouts.search);
    try {
      const result = await raceSignal(
        Promise.resolve().then(() => modules.search.searchHongguo(keyword, {
          page: currentPage,
          timeout: Math.max(1000, Math.floor(timeouts.search) - 500),
          retries: 1,
        })),
        scope.signal,
      );
      const items = Array.isArray(result?.results) ? result.results.map(mapSearchItem) : [];
      const resultPage = Number.isInteger(result?.page) && result.page >= 1 ? result.page : currentPage;
      return ok({ items, page: resultPage, pageSize: PAGE_SIZE, hasMore: result?.hasMore === true });
    } catch (error) {
      const aborted = scope.failure();
      if (aborted) return aborted;
      return classifyUpstreamError(error, 'UPSTREAM_ERROR');
    } finally {
      scope.dispose();
    }
  }

  async function series({ seriesId, signal } = {}) {
    if (signal?.aborted) return cancelled();
    const id = typeof seriesId === 'string' ? seriesId.trim() : (typeof seriesId === 'number' ? String(seriesId) : '');
    if (!/^\d{1,30}$/.test(id)) return fail('NOT_FOUND', '未找到该剧集', { source: SOURCE_ID });
    if (!capabilities.catalog) return fail('UPSTREAM_ERROR', '上游剧集模块不可用', { source: SOURCE_ID });
    const scope = createCallScope(signal, timeouts.series);
    try {
      const raw = await raceSignal(
        Promise.resolve().then(() => modules.hongguo.fetchEpisodeList(id, {
          signal: scope.signal,
          deadline: Date.now() + Math.floor(timeouts.series),
        })),
        scope.signal,
      );
      const mapped = mapSeriesDetail(raw, id);
      if (!mapped) return fail('NOT_FOUND', '未找到该剧集的分集信息', { source: SOURCE_ID });
      return ok(mapped);
    } catch (error) {
      const aborted = scope.failure();
      if (aborted) return aborted;
      return classifyUpstreamError(error, 'UPSTREAM_ERROR');
    } finally {
      scope.dispose();
    }
  }

  async function play({ seriesId, vid, quality = 'auto', signal } = {}) {
    if (signal?.aborted) return cancelled();
    const sid = typeof seriesId === 'string' ? seriesId.trim() : (typeof seriesId === 'number' ? String(seriesId) : '');
    const vidText = typeof vid === 'string' ? vid.trim() : (typeof vid === 'number' ? String(vid) : '');
    const requestedQuality = typeof quality === 'string' && quality.trim() ? quality.trim() : 'auto';
    if (/^(hema|custom|xifan):/.test(sid) || /^(hema|custom|xifan):/.test(vidText)) {
      return fail('UNSUPPORTED', '该来源不受服务端支持', { source: SOURCE_ID });
    }
    if (!/^\d{1,30}$/.test(sid)) return fail('NOT_FOUND', '未找到该剧集', { source: SOURCE_ID });
    if (!/^\d{1,30}$/.test(vidText)) return fail('VALIDATION_ERROR', '分集编号无效', { source: SOURCE_ID });
    if (!VALID_QUALITIES.has(requestedQuality)) {
      return fail('VALIDATION_ERROR', '不支持的清晰度参数（仅支持 auto、1080p、720p）', { source: SOURCE_ID });
    }
    if (!capabilities.playback) return fail('UPSTREAM_ERROR', '上游播放模块不可用', { source: SOURCE_ID });
    const scope = createCallScope(signal, timeouts.play);
    try {
      const raw = await raceSignal(
        Promise.resolve().then(() => modules.hongguo.fetchPlayUrlSingle(vidText, sid, {
          signal: scope.signal,
          quality: requestedQuality,
        })),
        scope.signal,
      );
      return mapPlayResult(raw, { seriesId: sid, vid: vidText, quality: requestedQuality });
    } catch (error) {
      const aborted = scope.failure();
      if (aborted) return aborted;
      return classifyUpstreamError(error, 'UPSTREAM_ERROR');
    } finally {
      scope.dispose();
    }
  }

  return { name: PROVIDER_NAME, capabilities, home, search, series, play };
}
