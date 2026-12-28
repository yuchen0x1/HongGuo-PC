// 共享核心：搜索规则（关键词归一化、跨来源去重、确定性排序、分页合并）。
// 纯 ESM；复用 models.mjs 的实体归一化；不依赖网络与运行时 locale（字符串比较按 UTF-16 码点，跨平台一致）。

import { normalizeSeries, toFiniteNumber, toIdString, toInteger, toText } from './models.mjs';

export const DEFAULT_SEARCH_PAGE_SIZE = 20;
export const MAX_SEARCH_PAGE_SIZE = 200;
export const MAX_KEYWORD_LENGTH = 100;

const SORT_KEYS = Object.freeze(['updatedAt', 'title', 'totalEpisodes', 'seriesId', 'relevance', 'score']);
const STRING_SORT_KEYS = Object.freeze(['title', 'seriesId']);

/**
 * 归一化搜索关键词：NFKC（全角→半角）、去零宽/控制字符、压缩空白、转小写、裁剪到 100 字符。
 * 非字符串返回空串；结果为空表示“无有效关键词”。
 */
export function normalizeKeyword(input) {
  if (typeof input !== 'string') return '';
  let text = input;
  if (typeof text.normalize === 'function') text = text.normalize('NFKC');
  text = text
    .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return text.slice(0, MAX_KEYWORD_LENGTH).trim();
}

/**
 * 按 seriesId 去重并合并跨来源结果（返回归一化后的新 Series 数组，保持首次出现顺序）。
 * 合并规则：标题/封面/简介取首个非空值；totalEpisodes 取最大；sourceIds 取有序并集；updatedAt 取最大。
 * 缺少 seriesId 的条目被丢弃；不修改入参。
 */
export function dedupeSeries(list) {
  if (!Array.isArray(list)) return [];
  const order = [];
  const map = new Map();
  for (const raw of list) {
    const series = normalizeSeries(raw);
    if (!series.seriesId) continue;
    const existing = map.get(series.seriesId);
    if (!existing) {
      map.set(series.seriesId, series);
      order.push(series.seriesId);
      continue;
    }
    if (!existing.title && series.title) existing.title = series.title;
    if (!existing.coverUrl && series.coverUrl) existing.coverUrl = series.coverUrl;
    if (!existing.summary && series.summary) existing.summary = series.summary;
    if (series.totalEpisodes > existing.totalEpisodes) existing.totalEpisodes = series.totalEpisodes;
    for (const sourceId of series.sourceIds) {
      if (!existing.sourceIds.includes(sourceId)) existing.sourceIds.push(sourceId);
    }
    if (series.updatedAt > existing.updatedAt) existing.updatedAt = series.updatedAt;
  }
  return order.map(seriesId => map.get(seriesId));
}

function sortValue(series, by) {
  if (by === 'title') return toText(series.title, 300);
  if (by === 'seriesId') return toIdString(series.seriesId);
  if (by === 'totalEpisodes') return toFiniteNumber(series.totalEpisodes, 0);
  if (by === 'relevance' || by === 'score') return toFiniteNumber(series.score ?? series.relevance, 0);
  return toFiniteNumber(series.updatedAt, 0);
}

/**
 * 确定性排序（稳定：相等项保持输入顺序），返回新数组，不修改入参。
 * by ∈ updatedAt(默认) | title | totalEpisodes | seriesId | relevance | score；
 * order 缺省：title/seriesId 升序，其余降序。未知排序键回退 updatedAt。字符串按码点比较，不使用运行时 locale。
 */
export function sortSeries(list, options = {}) {
  if (!Array.isArray(list)) return [];
  const opts = options !== null && typeof options === 'object' ? options : {};
  const by = SORT_KEYS.includes(opts.by) ? opts.by : 'updatedAt';
  const order = opts.order === 'asc' || opts.order === 'desc' ? opts.order : (STRING_SORT_KEYS.includes(by) ? 'asc' : 'desc');
  const direction = order === 'asc' ? 1 : -1;
  const decorated = list.map((item, index) => ({ item, index, key: sortValue(item && typeof item === 'object' ? item : {}, by) }));
  decorated.sort((a, b) => {
    if (a.key !== b.key) {
      if (typeof a.key === 'string' || typeof b.key === 'string') {
        const left = String(a.key);
        const right = String(b.key);
        return (left < right ? -1 : left > right ? 1 : 0) * direction;
      }
      return (a.key - b.key) * direction;
    }
    return a.index - b.index;
  });
  return decorated.map(entry => entry.item);
}

function flattenLists(input) {
  if (!Array.isArray(input)) return [];
  const lists = [];
  for (const entry of input) {
    if (Array.isArray(entry)) lists.push(...entry);
    else if (entry && typeof entry === 'object') lists.push(entry);
  }
  return lists;
}

/**
 * 合并多个来源的搜索结果：归一化 → 去重（按 seriesId）→ 确定性排序 → 分页切片。
 * @param {Array<Array<object>|object>} lists 各来源结果数组（也兼容直接传入单个 Series 数组）
 * @param {{ limit?: number, page?: number, offset?: number, by?: string, order?: 'asc'|'desc' }} [options]
 * @returns {object[]} 归一化后的 Series 数组
 */
export function mergeSearchResults(lists, options = {}) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const limitRaw = toInteger(opts.limit, { min: 0, max: MAX_SEARCH_PAGE_SIZE, fallback: DEFAULT_SEARCH_PAGE_SIZE });
  const limit = opts.limit === undefined ? DEFAULT_SEARCH_PAGE_SIZE : limitRaw;
  const page = Math.max(1, toInteger(opts.page, { min: 1, max: 1000000, fallback: 1 }));
  const offset = opts.offset === undefined
    ? (page - 1) * limit
    : toInteger(opts.offset, { min: 0, max: 100000000, fallback: 0 });
  const merged = sortSeries(dedupeSeries(flattenLists(lists)), { by: opts.by, order: opts.order });
  if (limit === 0) return [];
  return merged.slice(offset, offset + limit);
}
