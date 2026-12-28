// 共享核心：收藏 / 追剧 / 剧集管理（LibraryItem）规则。
// 纯 ESM；返回新对象、不修改入参、不读取系统时间（`now` 由调用方注入，缺省保留原 updatedAt）。

import { normalizeLibraryItem, toBoolean, toTimestamp } from './models.mjs';

function resolveNow(now, fallback) {
  if (now === undefined || now === null) return fallback;
  return toTimestamp(now);
}

function mutateLibraryItem(operation, item, value, options) {
  const base = normalizeLibraryItem(item);
  const next = { ...base, updatedAt: resolveNow(options?.now, base.updatedAt) };
  operation(next, value);
  return next;
}

/** 设置收藏标记，返回新的 LibraryItem。value 按布尔化规则处理；`now` 更新 updatedAt。 */
export function setFavorite(item, value, options = {}) {
  return mutateLibraryItem((next, flag) => { next.favorite = toBoolean(flag); }, item, value, options);
}

/** 设置追剧标记，返回新的 LibraryItem。 */
export function setFollowed(item, value, options = {}) {
  return mutateLibraryItem((next, flag) => { next.followed = toBoolean(flag); }, item, value, options);
}

/** 设置（下载/离线）管理标记，返回新的 LibraryItem。 */
export function setManaged(item, value, options = {}) {
  return mutateLibraryItem((next, flag) => { next.managed = toBoolean(flag); }, item, value, options);
}

/**
 * 生成墓碑版本（tombstone:true），保留其余字段与当前布尔状态；`now` 更新 updatedAt。
 * 墓碑是同步删除标记，回收由同步层按 180 天 + 活跃设备游标规则处理。
 */
export function tombstoneLibraryItem(item, options = {}) {
  const base = normalizeLibraryItem(item);
  return {
    ...base,
    tombstone: true,
    updatedAt: resolveNow(options?.now, base.updatedAt),
  };
}

/** 是否为有效（未删除）剧库条目；tombstone 或非对象均为 false。 */
export function isActiveLibraryItem(item) {
  if (!item || typeof item !== 'object') return false;
  return item.tombstone !== true;
}

/** 是否有任一本地用户动作（收藏/追剧/管理）；墓碑条目返回 false。 */
export function isTrackedLibraryItem(item) {
  if (!isActiveLibraryItem(item)) return false;
  return toBoolean(item.favorite) || toBoolean(item.followed) || toBoolean(item.managed);
}
