// Web 端服务组合：把 api-client 的 HTTP 信封结果归一化为界面可直接消费的领域数据。
// 约定（CONTRACTS §5/§6）：
//  - 所有方法返回 Promise<AppResult>（{ ok:true, data } | { ok:false, error }），不向外抛出；
//  - 播放地址（签名 URL）只在返回值中透传，不打印日志、不写入本机存储、不进入错误文案；
//  - 只保留可安全交给 <video> 的 http(s)/同源相对地址。
import { ERROR_CODES, fail, ok, toFailure } from '../../src/core/result.mjs';
import { normalizeEpisode, normalizeSeries } from '../../src/core/models.mjs';
import { isSafeMediaUrl } from './platform/web/url-safety.mjs';

function compareEpisodes(a, b) {
  if (a.vidIndex !== b.vidIndex) return a.vidIndex - b.vidIndex;
  return String(a.vid).localeCompare(String(b.vid), undefined, { numeric: true });
}

function normalizeSeriesList(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const output = [];
  for (const raw of rawItems) {
    const series = normalizeSeries(raw);
    if (series.seriesId) output.push(series);
  }
  return output;
}

/**
 * 判断单个播放源类型：'mp4'（直接可播）、'hls'（需浏览器原生 HLS）或 'other'（不支持）。
 * 仅当 type 缺失/未知时才按 URL 后缀保守推断；明确标记 other 的源保持 other。
 */
export function classifySource(source) {
  const rawType = typeof source?.type === 'string' ? source.type.trim().toLowerCase() : '';
  const url = typeof source?.url === 'string' ? source.url.trim() : '';
  let pathname = '';
  try {
    pathname = new URL(url, 'https://placeholder.invalid').pathname.toLowerCase();
  } catch {
    pathname = url.toLowerCase().split('?')[0].split('#')[0];
  }
  const looksHls = pathname.endsWith('.m3u8');
  if (rawType === 'hls' || rawType === 'application/vnd.apple.mpegurl' || rawType === 'application/x-mpegurl') return 'hls';
  if (rawType === 'other') return 'other';
  if (rawType === 'mp4' || rawType === 'video/mp4') return 'mp4';
  if (looksHls) return 'hls';
  if (/\.(mp4|m4v|webm|mov)$/.test(pathname)) return 'mp4';
  return 'other';
}

/**
 * 从服务端返回的 sources 中选择可播放源。
 * - 优先直接 MP4；
 * - 其次 HLS：仅在浏览器支持原生 HLS 时直接交给 <video>，否则返回 unsupported（绝不把不支持的地址硬塞给 video）；
 * - other / 无可用源：返回 unsupported 并给出原因，由界面显示明确中文提示。
 * @returns {{ mode: 'direct'|'unsupported', kind: 'mp4'|'hls'|'other'|'none', source: object|null, reason: string }}
 */
export function selectPlaybackSource(sources, { canPlayNativeHls = false } = {}) {
  const list = Array.isArray(sources) ? sources : [];
  const candidates = [];
  for (const source of list) {
    if (!source || typeof source !== 'object') continue;
    if (!isSafeMediaUrl(source.url)) continue;
    candidates.push({ source, kind: classifySource(source) });
  }
  const mp4 = candidates.find((candidate) => candidate.kind === 'mp4');
  if (mp4) return { mode: 'direct', kind: 'mp4', source: mp4.source, reason: '' };
  const hls = candidates.find((candidate) => candidate.kind === 'hls');
  if (hls) {
    if (canPlayNativeHls) return { mode: 'direct', kind: 'hls', source: hls.source, reason: '' };
    return { mode: 'unsupported', kind: 'hls', source: null, reason: 'HLS_UNSUPPORTED' };
  }
  if (candidates.some((candidate) => candidate.kind === 'other')) {
    return { mode: 'unsupported', kind: 'other', source: null, reason: 'SOURCE_UNSUPPORTED' };
  }
  return { mode: 'unsupported', kind: 'none', source: null, reason: 'NO_SOURCE' };
}

function normalizeSources(rawSources, preferredQuality) {
  const output = [];
  if (!Array.isArray(rawSources)) return output;
  for (const raw of rawSources) {
    if (!raw || typeof raw !== 'object') continue;
    const url = typeof raw.url === 'string' ? raw.url.trim() : '';
    if (!url || !isSafeMediaUrl(url)) continue;
    const type = raw.type === 'hls' || raw.type === 'mp4' || raw.type === 'other' ? raw.type : 'other';
    const quality = typeof raw.quality === 'string' && raw.quality.trim() ? raw.quality.trim() : preferredQuality;
    const label = typeof raw.label === 'string' ? raw.label.slice(0, 80) : '';
    output.push({ url, type, quality, label });
  }
  return output;
}

function normalizeHealth(data) {
  const source = data && typeof data === 'object' ? data : {};
  const protocol = source.protocol && typeof source.protocol === 'object' ? source.protocol : {};
  const capabilities = source.capabilities && typeof source.capabilities === 'object' ? source.capabilities : {};
  return {
    status: typeof source.status === 'string' ? source.status : 'unknown',
    name: typeof source.name === 'string' ? source.name : '',
    version: typeof source.version === 'string' ? source.version : '',
    protocol: {
      core: typeof protocol.core === 'string' ? protocol.core : '',
      sync: typeof protocol.sync === 'string' ? protocol.sync : '',
    },
    capabilities: {
      search: capabilities.search === true,
      catalog: capabilities.catalog === true,
      playback: capabilities.playback === true,
      sync: capabilities.sync === true,
      serverDownloads: capabilities.serverDownloads === true,
    },
  };
}

export function createWebServices({ api, library, settings, progress } = {}) {
  if (!api || typeof api.get !== 'function') {
    throw new TypeError('createWebServices 需要 api.get（来自 createApiClient）');
  }
  // library / progress 预留给后续视图/离线能力；当前服务方法只读 api 与 settings。
  void library;
  void progress;

  async function call(operation) {
    try {
      const result = await operation();
      if (result && typeof result === 'object' && typeof result.ok === 'boolean') return result;
      return fail(ERROR_CODES.INTERNAL, '服务返回了无法识别的结果', { source: 'web-services' });
    } catch (error) {
      return toFailure(error, { source: 'web-services' });
    }
  }

  function home({ signal } = {}) {
    return call(async () => {
      const result = await api.get('/catalog/home', { signal });
      if (!result.ok) return result;
      const data = result.data && typeof result.data === 'object' ? result.data : {};
      const rawSections = Array.isArray(data.sections) ? data.sections : [];
      const sections = rawSections
        .map((raw) => {
          const section = raw && typeof raw === 'object' ? raw : {};
          return {
            id: typeof section.id === 'string' ? section.id : '',
            title: typeof section.title === 'string' ? section.title : '',
            items: normalizeSeriesList(section.items),
          };
        })
        .filter((section) => section.id || section.title || section.items.length > 0);
      return ok({ sections });
    });
  }

  function search(keyword, page = 1, { signal } = {}) {
    return call(async () => {
      const q = typeof keyword === 'string' ? keyword.trim() : '';
      const pageNumber = Number.isInteger(page) && page > 0 ? page : 1;
      if (!q) return ok({ items: [], page: 1, pageSize: 20, hasMore: false });
      const result = await api.get('/search', { query: { q, page: pageNumber }, signal });
      if (!result.ok) return result;
      const data = result.data && typeof result.data === 'object' ? result.data : {};
      return ok({
        items: normalizeSeriesList(data.items),
        page: Number.isInteger(data.page) && data.page > 0 ? data.page : pageNumber,
        pageSize: Number.isFinite(data.pageSize) && data.pageSize > 0 ? Math.floor(data.pageSize) : 20,
        hasMore: data.hasMore === true,
      });
    });
  }

  function series(id, { signal } = {}) {
    return call(async () => {
      const seriesId = typeof id === 'string' ? id.trim() : '';
      if (!seriesId) return fail(ERROR_CODES.VALIDATION_ERROR, '缺少短剧 ID', { retryable: false });
      const result = await api.get(`/series/${encodeURIComponent(seriesId)}`, { signal });
      if (!result.ok) return result;
      const data = result.data && typeof result.data === 'object' ? result.data : {};
      const normalizedSeries = normalizeSeries(data.series || {});
      if (!normalizedSeries.seriesId) normalizedSeries.seriesId = seriesId;
      const episodes = (Array.isArray(data.episodes) ? data.episodes : [])
        .map((raw) => normalizeEpisode(raw))
        .filter((episode) => episode.vid)
        .map((episode) => (episode.seriesId ? episode : { ...episode, seriesId: normalizedSeries.seriesId }))
        .sort(compareEpisodes);
      return ok({ series: normalizedSeries, episodes });
    });
  }

  function play(seriesId, vid, quality, { signal } = {}) {
    return call(async () => {
      const sid = typeof seriesId === 'string' ? seriesId.trim() : '';
      const episodeId = typeof vid === 'string' ? vid.trim() : '';
      if (!sid || !episodeId) return fail(ERROR_CODES.VALIDATION_ERROR, '缺少短剧或剧集标识', { retryable: false });
      const snapshot = settings && typeof settings.getSnapshot === 'function' ? settings.getSnapshot() : null;
      const fallbackQuality = snapshot?.playback?.defaultQuality || 'auto';
      const preferred = typeof quality === 'string' && quality.trim() ? quality.trim() : fallbackQuality;
      const result = await api.get(`/series/${encodeURIComponent(sid)}/play`, {
        query: { vid: episodeId, quality: preferred },
        signal,
      });
      if (!result.ok) return result;
      const data = result.data && typeof result.data === 'object' ? result.data : {};
      const payload = {
        seriesId: typeof data.seriesId === 'string' && data.seriesId ? data.seriesId : sid,
        vid: typeof data.vid === 'string' && data.vid ? data.vid : episodeId,
        sources: normalizeSources(data.sources, preferred),
      };
      if (Number.isFinite(data.expiresAt)) payload.expiresAt = data.expiresAt;
      return ok(payload);
    });
  }

  function health({ signal } = {}) {
    return call(async () => {
      const result = await api.get('/health', { signal });
      if (!result.ok) return result;
      return ok(normalizeHealth(result.data));
    });
  }

  return { home, search, series, play, health };
}
