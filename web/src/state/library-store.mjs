// 本机资料库存储（收藏 / 追剧 / 观看历史）：纯逻辑，注入 storage 与 clock，可在 Node 单测中运行。
// 持久化 key：`hongguo.web.v1.library.v1`（前缀见 storage.mjs），载荷 schemaVersion = 1。
// 不修改入参；每次修改先尝试落盘，落盘失败则回滚内存状态并返回失败（不会假装保存成功）。
import {
  libraryEntityId,
  normalizeLibraryItem,
  normalizeWatchHistoryEntry,
} from '../../../src/core/models.mjs';
import { isTrackedLibraryItem, setFavorite, setFollowed, setManaged } from '../../../src/core/library.mjs';

export const LIBRARY_STORAGE_KEY = 'library.v1';
export const LIBRARY_SCHEMA_VERSION = 1;

function emptyState() {
  return { items: {}, history: {}, meta: {} };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeMeta(raw) {
  if (!isRecord(raw)) return { title: '', coverUrl: '', totalEpisodes: 0 };
  const title = typeof raw.title === 'string' ? raw.title.slice(0, 300) : '';
  const coverUrl = typeof raw.coverUrl === 'string' ? raw.coverUrl.slice(0, 2048) : '';
  const totalEpisodes = Number.isFinite(raw.totalEpisodes) && raw.totalEpisodes > 0 ? Math.floor(raw.totalEpisodes) : 0;
  return { title, coverUrl, totalEpisodes };
}

function hydrate(stored) {
  const state = emptyState();
  if (!isRecord(stored)) return state;

  // items 兼容对象映射与旧数组形态
  const rawItems = isRecord(stored.items) ? Object.values(stored.items) : Array.isArray(stored.items) ? stored.items : [];
  for (const raw of rawItems) {
    const item = normalizeLibraryItem(raw);
    if (!item.seriesId) continue;
    if (!isTrackedLibraryItem(item)) continue;
    state.items[libraryEntityId(item.seriesId)] = item;
  }

  const rawHistory = isRecord(stored.history) ? Object.values(stored.history) : Array.isArray(stored.history) ? stored.history : [];
  for (const raw of rawHistory) {
    const entry = normalizeWatchHistoryEntry(raw);
    if (!entry.seriesId || !entry.lastVid) continue;
    state.history[entry.seriesId] = entry;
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
  return {
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    items: state.items,
    history: state.history,
    meta: state.meta,
  };
}

function seriesIdentity(series) {
  if (!isRecord(series)) return null;
  if (typeof series.seriesId === 'string' && series.seriesId.trim()) return series;
  return null;
}

function sortItems(items) {
  return items.slice().sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return a.seriesId < b.seriesId ? -1 : a.seriesId > b.seriesId ? 1 : 0;
  });
}

export function createLibraryStore({ storage, clock = () => Date.now() } = {}) {
  if (!storage || typeof storage.getJson !== 'function' || typeof storage.setJson !== 'function') {
    throw new TypeError('createLibraryStore 需要 createSafeStorage() 生成的 storage');
  }

  let state = hydrate(storage.getJson(LIBRARY_STORAGE_KEY, null));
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
    const result = storage.setJson(LIBRARY_STORAGE_KEY, toPayload(next));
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

  function getItem(seriesId) {
    const id = typeof seriesId === 'string' ? seriesId.trim() : '';
    if (!id) return null;
    return state.items[libraryEntityId(id)] || null;
  }

  function isFavorite(seriesId) {
    const item = getItem(seriesId);
    return Boolean(item && item.favorite && !item.tombstone);
  }

  function isFollowed(seriesId) {
    const item = getItem(seriesId);
    return Boolean(item && item.followed && !item.tombstone);
  }

  function isManaged(seriesId) {
    const item = getItem(seriesId);
    return Boolean(item && item.managed && !item.tombstone);
  }

  function buildBaseItem(series, seriesId, now) {
    const existing = getItem(seriesId);
    const title = typeof series.title === 'string' && series.title.trim() ? series.title.trim() : existing?.title || '';
    const coverUrl = typeof series.coverUrl === 'string' && series.coverUrl.trim() ? series.coverUrl.trim() : existing?.coverUrl || '';
    const base = existing || normalizeLibraryItem({ seriesId, title, coverUrl, updatedAt: now });
    return normalizeLibraryItem({ ...base, title, coverUrl });
  }

  function upsertMeta(nextMeta, series, seriesId) {
    if (!isRecord(series)) return nextMeta;
    const prev = nextMeta[seriesId] || sanitizeMeta(null);
    const title = typeof series.title === 'string' && series.title.trim() ? series.title.trim() : prev.title;
    const coverUrl = typeof series.coverUrl === 'string' && series.coverUrl.trim() ? series.coverUrl.trim() : prev.coverUrl;
    const totalEpisodes = Number.isFinite(series.totalEpisodes) && series.totalEpisodes > 0 ? Math.floor(series.totalEpisodes) : prev.totalEpisodes;
    if (title === prev.title && coverUrl === prev.coverUrl && totalEpisodes === prev.totalEpisodes) return nextMeta;
    return { ...nextMeta, [seriesId]: { title, coverUrl, totalEpisodes } };
  }

  function applyToItem(series, value, coreSetter, options) {
    const identity = seriesIdentity(series);
    if (!identity) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '缺少短剧标识' } };
    const seriesId = identity.seriesId.trim();
    const now = nowOf(options);
    const base = buildBaseItem(identity, seriesId, now);
    const updated = coreSetter(base, value, { now });
    const nextItems = { ...state.items };
    const entityId = libraryEntityId(seriesId);
    if (isTrackedLibraryItem(updated)) nextItems[entityId] = updated;
    else delete nextItems[entityId];
    const next = { ...state, items: nextItems, meta: upsertMeta(state.meta, identity, seriesId) };
    const committed = commit(next);
    if (!committed.ok) return committed;
    return { ok: true, item: isTrackedLibraryItem(updated) ? updated : null };
  }

  function applyFavorite(series, value, options) {
    return applyToItem(series, value, setFavorite, options);
  }

  function applyFollowed(series, value, options) {
    return applyToItem(series, value, setFollowed, options);
  }

  function applyManaged(series, value, options) {
    return applyToItem(series, value, setManaged, options);
  }

  function toggleFavorite(series, options) {
    const identity = seriesIdentity(series);
    if (!identity) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '缺少短剧标识' } };
    return applyFavorite(identity, !isFavorite(identity.seriesId.trim()), options);
  }

  function toggleFollowed(series, options) {
    const identity = seriesIdentity(series);
    if (!identity) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '缺少短剧标识' } };
    return applyFollowed(identity, !isFollowed(identity.seriesId.trim()), options);
  }

  // 记录观看历史（按剧维度保存最近观看的剧集）；不覆盖已有的其它字段
  function recordWatch(series, episode, options) {
    const identity = seriesIdentity(series);
    const seriesId = identity ? identity.seriesId.trim() : '';
    const vid = typeof episode?.vid === 'string' ? episode.vid.trim() : '';
    if (!seriesId || !vid) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '缺少短剧或剧集标识' } };
    const now = nowOf(options);
    const entry = normalizeWatchHistoryEntry({
      seriesId,
      lastVid: vid,
      lastVidIndex: episode.vidIndex,
      lastPlayedAt: now,
      source: 'web',
    });
    const nextHistory = { ...state.history, [seriesId]: entry };
    const next = { ...state, history: nextHistory, meta: upsertMeta(state.meta, identity, seriesId) };
    const committed = commit(next);
    if (!committed.ok) return committed;
    return { ok: true, entry };
  }

  function removeHistory(seriesId, options) {
    const id = typeof seriesId === 'string' ? seriesId.trim() : String(seriesId ?? '').trim();
    if (!id) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '缺少短剧标识' } };
    void options;
    if (!state.history[id]) return { ok: true, removed: false };
    const nextHistory = { ...state.history };
    delete nextHistory[id];
    const committed = commit({ ...state, history: nextHistory });
    if (!committed.ok) return committed;
    return { ok: true, removed: true };
  }

  function getHistory(seriesId) {
    const id = typeof seriesId === 'string' ? seriesId.trim() : '';
    if (!id) return null;
    return state.history[id] || null;
  }

  function getMeta(seriesId) {
    const id = typeof seriesId === 'string' ? seriesId.trim() : '';
    if (!id) return { title: '', coverUrl: '', totalEpisodes: 0 };
    return state.meta[id] || { title: '', coverUrl: '', totalEpisodes: 0 };
  }

  function listFavorites() {
    return sortItems(Object.values(state.items).filter((item) => item.favorite && !item.tombstone));
  }

  function listFollowed() {
    return sortItems(Object.values(state.items).filter((item) => item.followed && !item.tombstone));
  }

  function listHistory() {
    return Object.values(state.history)
      .map((entry) => {
        const meta = state.meta[entry.seriesId] || { title: '', coverUrl: '', totalEpisodes: 0 };
        return { ...entry, title: meta.title, coverUrl: meta.coverUrl, totalEpisodes: meta.totalEpisodes };
      })
      .sort((a, b) => {
        if (b.lastPlayedAt !== a.lastPlayedAt) return b.lastPlayedAt - a.lastPlayedAt;
        return a.seriesId < b.seriesId ? -1 : a.seriesId > b.seriesId ? 1 : 0;
      });
  }

  function reload() {
    state = hydrate(storage.getJson(LIBRARY_STORAGE_KEY, null));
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
    getItem,
    isFavorite,
    isFollowed,
    isManaged,
    getHistory,
    getMeta,
    listFavorites,
    listFollowed,
    listHistory,
    setFavorite: applyFavorite,
    setFollowed: applyFollowed,
    setManaged: applyManaged,
    toggleFavorite,
    toggleFollowed,
    recordWatch,
    removeHistory,
  };
}
