// HongGuo HarmonyOS NEXT — 播放规则（下一集选择 / 续播位置裁剪）
// 对齐 src/core/playback.mjs 的 pickNextEpisode / computeResumePosition；尚未运行跨语言夹具。
// 顺序以 vidIndex 为准，不按 vid 字符串排序。

import { Episode, PlaybackIntent, PlaybackProgress } from './Models';

/**
 * 稳定排序：vidIndex 升序 → vid 字符串升序 → 原始下标（与 src/core/playback.mjs 的排序次级键一致）。
 */
export function orderByVidIndex(episodes: Episode[]): Episode[] {
  const indexed: Episode[] = episodes.slice();
  // ArkTS 的 sort 不保证稳定；用原始下标做最终次级键。
  const withIndex: number[] = [];
  for (let i = 0; i < indexed.length; i++) {
    withIndex.push(i);
  }
  withIndex.sort((a: number, b: number) => {
    const byIndex = indexed[a].vidIndex - indexed[b].vidIndex;
    if (byIndex !== 0) {
      return byIndex;
    }
    if (indexed[a].vid !== indexed[b].vid) {
      return indexed[a].vid < indexed[b].vid ? -1 : 1;
    }
    return a - b;
  });
  const ordered: Episode[] = [];
  withIndex.forEach((index: number) => {
    ordered.push(indexed[index]);
  });
  return ordered;
}

/**
 * 当前集之后的一集。
 * - autoNext 为 false 返回 undefined（尊重“自动下一集”设置）；
 * - 当前 vid 不存在或已是最后一集返回 undefined。
 */
export function pickNextEpisode(episodes: Episode[], currentVid: string, autoNext: boolean = true): Episode | undefined {
  if (!autoNext) {
    return undefined;
  }
  const ordered = orderByVidIndex(episodes);
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i].vid === currentVid) {
      return i + 1 < ordered.length ? ordered[i + 1] : undefined;
    }
  }
  return undefined;
}

export function pickPreviousEpisode(episodes: Episode[], currentVid: string): Episode | undefined {
  const ordered = orderByVidIndex(episodes);
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i].vid === currentVid) {
      return i > 0 ? ordered[i - 1] : undefined;
    }
  }
  return undefined;
}

/**
 * 续播位置（秒），对齐 src/core/playback.mjs computeResumePosition：
 * - 无进度或已完成 → 0；
 * - positionSec 非有限/负数按 0；
 * - 时长优先取参数 durationSec（>0 且有限），否则 progress.durationSec；
 *   时长 > 0 时裁剪到 [0, max(0, duration - 1)]，时长未知（<=0）时保留 positionSec 本身（只保证非负）；
 * - 四舍五入保留 1 位小数（与 JS Math.round(position * 10) / 10 一致）。
 */
export function resumePosition(progress: PlaybackProgress | undefined, durationSec?: number): number {
  if (!progress || progress.completed) {
    return 0;
  }
  const rawPosition = progress.positionSec;
  let position = Number.isFinite(rawPosition) && rawPosition > 0 ? rawPosition : 0;
  const explicitDuration: number = (durationSec !== undefined && Number.isFinite(durationSec) && durationSec > 0)
    ? durationSec : 0;
  const progressDuration = Number.isFinite(progress.durationSec) ? Math.max(0, progress.durationSec) : 0;
  const duration = explicitDuration > 0 ? explicitDuration : progressDuration;
  if (duration > 0) {
    position = Math.min(position, Math.max(0, duration - 1));
  }
  position = Math.max(0, position);
  return Math.round(position * 10) / 10;
}

/** 秒 → "m:ss" / "h:mm:ss"；无效或非正值返回空串。 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '';
  }
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (value: number): string => value < 10 ? `0${value}` : `${value}`;
  if (h > 0) {
    return `${h}:${two(m)}:${two(s)}`;
  }
  return `${m}:${two(s)}`;
}

/** 构造“从头播放”的重置记录：intent=reset，resetGeneration+1，位置 0，未完成。 */
export function createResetProgress(existing: PlaybackProgress | undefined, seriesId: string, vid: string,
  vidIndex: number, now: number, updatedBy: string, durationSec: number): PlaybackProgress {
  const reset = new PlaybackProgress();
  reset.seriesId = seriesId;
  reset.vid = vid;
  reset.vidIndex = vidIndex;
  reset.positionSec = 0;
  const previousDuration = existing ? existing.durationSec : 0;
  reset.durationSec = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : previousDuration;
  reset.completed = false;
  reset.intent = PlaybackIntent.RESET;
  reset.resetGeneration = (existing ? existing.resetGeneration : 0) + 1;
  reset.updatedAt = now;
  reset.updatedBy = updatedBy;
  return reset;
}
