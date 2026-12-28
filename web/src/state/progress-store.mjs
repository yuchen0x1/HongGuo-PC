// 本机播放进度存储：按 `progressEntityId(seriesId, vid)` 保存每集进度与续播信息。
// 持久化 key：`hongguo.web.v1.progress.v1`，载荷 `{ schemaVersion: 1, entries, meta }`。
// 续播位置统一由 src/core/playback.mjs 的 computeResumePosition 计算（completed 归零、裁剪到 duration-1）。
// 不保存任何播放地址/签名 URL；只保存本地可重建的剧集标识、标题与进度数字。
import { normalizePlaybackProgress, progressEntityId } from '../../../src/core/models.mjs';
import { computeResumePosition } from '../../../src/core/playback.mjs';

export const PROGRESS_STORAGE_KEY = 'progress.v1';
export const PROGRESS_SCHEMA_VERSION = 1;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function emptyState() {
  return { entries: {}, meta: {} };
}

function sanitizeMeta(raw) {
  if (!isRecord(raw)) return { title: '', coverUrl: '', totalEpisodes: 0, updatedAt: 0 };
  return {
    title: typeof raw.title === 'string' ? raw.title.slice(0, 300) : '',
    coverUrl: typeof raw.coverUrl === 'string' ? raw.coverUrl.slice(0, 2048) : '',
    totalEpisodes: Number.isFinite(raw.totalEpisodes) && raw.totalEpisodes > 0 ? Math.floor(raw.totalEpisodes) : 0,
    updatedAt: Number.isFinite(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : 0,
  };
}

function hydrate(stored) {
  const state = emptyState();
  if (!isRecord(stored)) return state;
  const rawEntries = isRecord(stored.entries) ? Object.values(stored.entries) : Array.isArray(stored.entries) ? stored.entries : [];
  for (const raw of rawEntries) {
    const progress = normalizePlaybackProgress(raw);
    if (!progress.seriesId || !progress.vid) continue;
    if (progress.intent === 'reset') continue;
    state.entries[progressEntityId(progress.seriesId, progress.vid)] = progress;
  }
  if (isRecord(stored.meta)) {
    for (const [seriesId, raw] of Object.entries(stored.meta)) {
      if (typeof seriesId !== 'string' || !seriesId) continue;
      state.meta[seriesId] = sanitizeMeta(raw);
    }
  }
  return state;
}

function toPayload(state) {
  return { schemaVersion: PROGRESS_SCHEMA_VERSION, entries: state.entries, meta: state.meta };
}

function sortByUpdatedDesc(entries) {
  return entries.slice().sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    if (b.vidIndex !== a.vidIndex) return b.vidIndex - a.vidIndex;
    return a.vid < b.vid ? -1 : a.vid > b.vid ? 1 : 0;
  });
}

function roundPosition(value) {
  return Math.round(value * 10) / 10;
}

export function createProgressStore({ storage, clock = () => Date.now() } = {}) {
  if (!storage || typeof storage.getJson !== 'function' || typeof storage.setJson !== 'function') {
    throw new TypeError('createProgressStore 需要 createSafeStorage() 生成的 storage');
  }

  let state = hydrate(storage.getJson(PROGRESS_STORAGE_KEY, null));
  const listeners = new Set();

  function emit() {
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        /* 订阅者异常不影响存储 */
      }
    }
  }

  function commit(next) {
    const result = storage.setJson(PROGRESS_STORAGE_KEY, toPayload(next));
    if (!result || result.ok !== true) {
      return { ok: false, error: { code: 'STORAGE_ERROR', message: (result && result.message) || '本机存储写入失败' } };
    }
    state = next;
    emit();
    return { ok: true };
  }

  function nowOf(options) {
    if (options && Number.isFinite(options.now)) return options.now;
    return clock();
  }

  function mergeMeta(meta, seriesId, series, now) {
    if (!isRecord(series)) return meta;
    const prev = meta[seriesId] || sanitizeMeta(null);
    const title = typeof series.title === 'string' && series.title.trim() ? series.title.trim() : prev.title;
    const coverUrl = typeof series.coverUrl === 'string' && series.coverUrl.trim() ? series.coverUrl.trim() : prev.coverUrl;
    const totalEpisodes = Number.isFinite(series.totalEpisodes) && series.totalEpisodes > 0 ? Math.floor(series.totalEpisodes) : prev.totalEpisodes;
    return { ...meta, [seriesId]: { title, coverUrl, totalEpisodes, updatedAt: now } };
  }

  /**
   * 保存单集进度。
   * @param {{ seriesId: string, vid: string, vidIndex?: number, positionSec: number, durationSec?: number, completed?: boolean, intent?: string, series?: { title?: string, coverUrl?: string, totalEpisodes?: number } }} input
   */
  function saveProgress(input, options = {}) {
    if (!isRecord(input)) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '进度参数无效' } };
    const seriesId = typeof input.seriesId === 'string' ? input.seriesId.trim() : '';
    const vid = typeof input.vid === 'string' ? input.vid.trim() : '';
    if (!seriesId || !vid) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '缺少短剧或剧集标识' } };

    const now = nowOf(options);
    const entityId = progressEntityId(seriesId, vid);
    const existing = state.entries[entityId] || null;
    const intent = typeof input.intent === 'string' ? input.intent : 'sample';
    const baseMeta = isRecord(input.series) && seriesId ? mergeMeta(state.meta, seriesId, input.series, now) : state.meta;

    if (intent === 'reset') {
      if (!existing) return { ok: true, progress: null };
      const nextEntries = { ...state.entries };
      delete nextEntries[entityId];
      const committed = commit({ entries: nextEntries, meta: baseMeta });
      if (!committed.ok) return committed;
      return { ok: true, progress: null };
    }

    const durationRaw = Number.isFinite(input.durationSec) ? input.durationSec : existing?.durationSec ?? 0;
    const durationSec = Math.max(0, durationRaw);
    let positionSec = Number.isFinite(input.positionSec) ? Math.max(0, input.positionSec) : 0;
    const completed = input.completed === true;
    if (completed && durationSec > 0) positionSec = Math.min(Math.max(positionSec, durationSec), durationSec);
    if (durationSec > 0) positionSec = Math.min(positionSec, durationSec);

    const progress = normalizePlaybackProgress({
      seriesId,
      vid,
      vidIndex: Number.isFinite(input.vidIndex) ? input.vidIndex : existing?.vidIndex ?? 0,
      positionSec: roundPosition(positionSec),
      durationSec: roundPosition(durationSec),
      completed,
      intent,
      resetGeneration: existing?.resetGeneration ?? 0,
      updatedAt: now,
      updatedBy: 'web',
    });

    const nextEntries = { ...state.entries, [entityId]: progress };
    const committed = commit({ entries: nextEntries, meta: baseMeta });
    if (!committed.ok) return committed;
    return { ok: true, progress };
  }

  function getProgress(seriesId, vid) {
    if (typeof seriesId !== 'string' || typeof vid !== 'string') return null;
    const id = progressEntityId(seriesId.trim(), vid.trim());
    return state.entries[id] || null;
  }

  /** 续播位置（秒）：computed by core computeResumePosition；无进度/已看完返回 0。 */
  function getResumePosition(seriesId, vid, { durationSec = 0 } = {}) {
    const entry = getProgress(seriesId, vid);
    if (!entry) return 0;
    const fallbackDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
    return computeResumePosition(entry, { durationSec: fallbackDuration });
  }

  function getSeriesProgressMap(seriesId) {
    const id = typeof seriesId === 'string' ? seriesId.trim() : '';
    const map = {};
    if (!id) return map;
    for (const entry of Object.values(state.entries)) {
      if (entry.seriesId === id) map[entry.vid] = entry;
    }
    return map;
  }

  function getLatestForSeries(seriesId) {
    const id = typeof seriesId === 'string' ? seriesId.trim() : '';
    if (!id) return null;
    const entries = Object.values(state.entries).filter((entry) => entry.seriesId === id);
    if (entries.length === 0) return null;
    return sortByUpdatedDesc(entries)[0];
  }

  /** 继续播放指针：该剧最近一次「未看完」的进度（忽略已完成与 reset 条目）；没有则返回 null。 */
  function getResumeForSeries(seriesId) {
    const id = typeof seriesId === 'string' ? seriesId.trim() : '';
    if (!id) return null;
    const entries = Object.values(state.entries).filter(
      (entry) => entry.seriesId === id && !entry.completed && entry.intent !== 'reset' && entry.positionSec > 0,
    );
    if (entries.length === 0) return null;
    return sortByUpdatedDesc(entries)[0];
  }

  /** 继续观看列表（按最近更新时间倒序），附带剧名/封面（来自本机 meta）。 */
  function listContinue({ limit = 12 } = {}) {
    const max = Number.isInteger(limit) && limit > 0 ? limit : 12;
    const entries = Object.values(state.entries)
      .filter((entry) => !entry.completed && entry.intent !== 'reset' && entry.positionSec > 0)
      .sort((a, b) => {
        if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
        return a.seriesId < b.seriesId ? -1 : a.seriesId > b.seriesId ? 1 : 0;
      })
      .slice(0, max);
    return entries.map((entry) => {
      const meta = state.meta[entry.seriesId] || sanitizeMeta(null);
      const ratio = entry.durationSec > 0 ? Math.min(1, Math.max(0, entry.positionSec / entry.durationSec)) : 0;
      return {
        seriesId: entry.seriesId,
        vid: entry.vid,
        vidIndex: entry.vidIndex,
        positionSec: entry.positionSec,
        durationSec: entry.durationSec,
        completed: entry.completed,
        updatedAt: entry.updatedAt,
        title: meta.title,
        coverUrl: meta.coverUrl,
        totalEpisodes: meta.totalEpisodes,
        ratio,
        percent: Math.round(ratio * 100),
      };
    });
  }

  function removeEntry(seriesId, vid) {
    const id = typeof seriesId === 'string' ? seriesId.trim() : '';
    const episodeId = typeof vid === 'string' ? vid.trim() : '';
    if (!id || !episodeId) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '缺少短剧或剧集标识' } };
    const entityId = progressEntityId(id, episodeId);
    if (!state.entries[entityId]) return { ok: true, removed: false };
    const nextEntries = { ...state.entries };
    delete nextEntries[entityId];
    const committed = commit({ entries: nextEntries, meta: state.meta });
    if (!committed.ok) return committed;
    return { ok: true, removed: true };
  }

  function removeSeries(seriesId) {
    const id = typeof seriesId === 'string' ? seriesId.trim() : '';
    if (!id) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '缺少短剧标识' } };
    const nextEntries = {};
    let removed = 0;
    for (const [key, entry] of Object.entries(state.entries)) {
      if (entry.seriesId === id) removed += 1;
      else nextEntries[key] = entry;
    }
    if (removed === 0) return { ok: true, removed: 0 };
    const nextMeta = { ...state.meta };
    delete nextMeta[id];
    const committed = commit({ entries: nextEntries, meta: nextMeta });
    if (!committed.ok) return committed;
    return { ok: true, removed };
  }

  function getMeta(seriesId) {
    const id = typeof seriesId === 'string' ? seriesId.trim() : '';
    return state.meta[id] || sanitizeMeta(null);
  }

  function reload() {
    state = hydrate(storage.getJson(PROGRESS_STORAGE_KEY, null));
    emit();
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function getSnapshot() {
    return state;
  }

  return {
    subscribe,
    getSnapshot,
    reload,
    saveProgress,
    getProgress,
    getResumePosition,
    getSeriesProgressMap,
    getLatestForSeries,
    getResumeForSeries,
    listContinue,
    removeEntry,
    removeSeries,
    getMeta,
  };
}
