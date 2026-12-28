// 共享核心：播放会话状态机、连播与续播位置（docs/cross-platform-architecture.md §2.4、§3.2）。
// 纯 ESM；不访问 DOM / 媒体元素 / 系统时间。播放器（平台适配层）只上报事件并执行返回的指令。
//
// 状态：
//   idle → preparing → ready → playing ⇄ paused
//                      playing/ready/paused → buffering → (playing|paused)
//                      preparing/ready/playing/paused/buffering → retrying → preparing …（或 failed）
//                      playing → ended；任意活动状态 → cancelled / idle(reset)
//
// 事件（PLAYBACK_SESSION_EVENTS）：平台 → core。`transitionPlayback(state, event)` 是纯函数：
//   - 不修改 state / event；
//   - 返回 { state, effects, accepted, reason? }；state 为新的状态对象（带单调递增 revision）；
//   - 非法或未知事件不会改变状态：accepted=false，state 为原值的新拷贝，effects=[]，reason 说明原因；
//   - effects 是供平台执行的纯数据指令（PLAYBACK_EFFECTS）：
//       request-source  准备片源（load / retry 后）
//       request-play    让媒体元素开始/恢复播放（play）
//       pause-playback  暂停媒体元素（pause）
//       stop            释放/中止当前片源（cancel / reset）
//       request-next    当前集播完且 autoNext：平台用 pickNextEpisode 取下一集并派发 load
//       schedule-retry  可重试错误：平台等待（可用退避）后派发 retry
//       notify-error    终态失败：平台展示脱敏错误（带 errorCode）
// `attempt` 表示已失败的次数；`maxAttempts` 表示允许的自动重试次数（首次失败后最多重试 maxAttempts 次）。

import { normalizeEpisode, toBoolean, toFiniteNumber, toIdString, toInteger, toNonNegativeNumber, toText } from './models.mjs';

export const PLAYBACK_STATES = Object.freeze({
  IDLE: 'idle',
  PREPARING: 'preparing',
  READY: 'ready',
  PLAYING: 'playing',
  PAUSED: 'paused',
  BUFFERING: 'buffering',
  RETRYING: 'retrying',
  ENDED: 'ended',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
});

export const PLAYBACK_STATE_LIST = Object.freeze(Object.values(PLAYBACK_STATES));

export const PLAYBACK_SESSION_EVENTS = Object.freeze({
  LOAD: 'load',
  READY: 'ready',
  PLAY: 'play',
  PLAYING: 'playing',
  PAUSE: 'pause',
  PAUSED: 'paused',
  WAITING: 'waiting',
  BUFFERED: 'buffered',
  PROGRESS: 'progress',
  ENDED: 'ended',
  ERROR: 'error',
  RETRY: 'retry',
  CANCEL: 'cancel',
  RESET: 'reset',
  SET_AUTO_NEXT: 'set-auto-next',
});

export const PLAYBACK_EFFECTS = Object.freeze({
  REQUEST_SOURCE: 'request-source',
  REQUEST_PLAY: 'request-play',
  PAUSE_PLAYBACK: 'pause-playback',
  STOP: 'stop',
  REQUEST_NEXT: 'request-next',
  SCHEDULE_RETRY: 'schedule-retry',
  NOTIFY_ERROR: 'notify-error',
});

export const DEFAULT_MAX_PLAYBACK_ATTEMPTS = 3;

const RETRYABLE_PLAYBACK_CODES = Object.freeze(['NETWORK_ERROR', 'TIMEOUT', 'UPSTREAM_ERROR', 'RATE_LIMITED']);
const ACTIVE_STATUSES = Object.freeze([
  PLAYBACK_STATES.PREPARING,
  PLAYBACK_STATES.READY,
  PLAYBACK_STATES.PLAYING,
  PLAYBACK_STATES.PAUSED,
  PLAYBACK_STATES.BUFFERING,
  PLAYBACK_STATES.RETRYING,
]);

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function firstDefined(...candidates) {
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== null) return candidate;
  }
  return undefined;
}

/** 把播放位置裁剪到 [0, durationSec]（duration 未知或 <=0 时只保证非负）。 */
export function clampPlaybackPosition(position, durationSec = 0) {
  const value = Math.max(0, toFiniteNumber(position, 0));
  const duration = toNonNegativeNumber(durationSec, 0);
  return duration > 0 ? Math.min(value, duration) : value;
}

/** 创建播放会话初始状态（idle）。episode 可为分集对象或 vid 字符串；options 可含 autoNext / maxAttempts。 */
export function createPlaybackState(seriesId, episode = {}, options = {}) {
  const ep = typeof episode === 'string' || typeof episode === 'number' ? { vid: episode } : (isRecord(episode) ? episode : {});
  const opts = isRecord(options) ? options : {};
  const normalized = normalizeEpisode({ ...ep, seriesId: toIdString(seriesId) || ep.seriesId || ep.series_id });
  return {
    seriesId: normalized.seriesId,
    vid: normalized.vid,
    vidIndex: normalized.vidIndex,
    status: PLAYBACK_STATES.IDLE,
    positionSec: 0,
    durationSec: normalized.durationSec,
    attempt: 0,
    maxAttempts: toInteger(opts.maxAttempts, { min: 1, max: 20, fallback: DEFAULT_MAX_PLAYBACK_ATTEMPTS }),
    autoNext: opts.autoNext === undefined ? true : toBoolean(opts.autoNext),
    errorCode: '',
    resumeStatus: '',
    revision: 0,
  };
}

function coerceState(state) {
  if (!isRecord(state)) return null;
  const status = PLAYBACK_STATE_LIST.includes(state.status) ? state.status : PLAYBACK_STATES.IDLE;
  return {
    seriesId: toIdString(state.seriesId),
    vid: toIdString(state.vid),
    vidIndex: toInteger(state.vidIndex, { max: 10000000 }),
    status,
    positionSec: toNonNegativeNumber(state.positionSec, 0),
    durationSec: toNonNegativeNumber(state.durationSec, 0),
    attempt: toInteger(state.attempt, { max: 1000 }),
    maxAttempts: toInteger(state.maxAttempts, { min: 1, max: 20, fallback: DEFAULT_MAX_PLAYBACK_ATTEMPTS }),
    autoNext: state.autoNext === undefined ? true : toBoolean(state.autoNext),
    errorCode: toText(state.errorCode, 64),
    resumeStatus: typeof state.resumeStatus === 'string' ? state.resumeStatus : '',
    revision: toInteger(state.revision, { max: Number.MAX_SAFE_INTEGER }),
  };
}

function reject(current, reason) {
  return { state: { ...current }, effects: [], accepted: false, reason };
}

function accept(current, patch, effects = []) {
  return { state: { ...current, ...patch, revision: current.revision + 1 }, effects, accepted: true };
}

function normalizeEvent(event) {
  if (typeof event === 'string') return { type: event.trim().toLowerCase(), data: {} };
  if (!isRecord(event)) return { type: '', data: {} };
  const rawType = firstDefined(event.type, event.name, event.event);
  return { type: toText(rawType, 64).toLowerCase(), data: event };
}

/**
 * 事件驱动的纯状态迁移。详见文件头注释。
 * @returns {{ state: object, effects: object[], accepted: boolean, reason?: string }}
 */
export function transitionPlayback(state, event) {
  const current = coerceState(state);
  if (!current) return { state: createPlaybackState(''), effects: [], accepted: false, reason: 'invalid-state' };
  const { type, data } = normalizeEvent(event);
  if (!type) return reject(current, 'invalid-event');
  const status = current.status;

  switch (type) {
    case PLAYBACK_SESSION_EVENTS.LOAD: {
      const ep = isRecord(data.episode) ? data.episode : {};
      const episodeProvided = isRecord(data.episode) || data.vid !== undefined;
      let seriesId = toIdString(firstDefined(data.seriesId, ep.seriesId, ep.series_id)) || current.seriesId;
      let vid = current.vid;
      let vidIndex = current.vidIndex;
      if (episodeProvided) {
        const merged = normalizeEpisode({ ...ep, seriesId, vid: firstDefined(data.vid, ep.vid, ep.videoId, ep.video_id) });
        if (merged.seriesId) seriesId = merged.seriesId;
        if (merged.vid) vid = merged.vid;
        const explicitIndex = firstDefined(data.vidIndex, ep.vidIndex, ep.vid_index);
        if (explicitIndex !== undefined) vidIndex = merged.vidIndex;
        else if (vid !== current.vid) vidIndex = merged.vidIndex;
      }
      const explicitDuration = firstDefined(data.durationSec, ep.durationSec, ep.duration_sec);
      const durationSec = explicitDuration === undefined
        ? (vid === current.vid ? current.durationSec : 0)
        : toNonNegativeNumber(explicitDuration, 0);
      const positionSec = clampPlaybackPosition(toNonNegativeNumber(data.positionSec, 0), durationSec);
      const maxAttempts = data.maxAttempts === undefined
        ? current.maxAttempts
        : toInteger(data.maxAttempts, { min: 1, max: 20, fallback: current.maxAttempts });
      return accept(current, {
        seriesId,
        vid,
        vidIndex,
        status: PLAYBACK_STATES.PREPARING,
        attempt: 0,
        errorCode: '',
        durationSec,
        positionSec,
        maxAttempts,
        resumeStatus: '',
      }, [{
        type: PLAYBACK_EFFECTS.REQUEST_SOURCE,
        seriesId,
        vid,
        vidIndex,
        attempt: 0,
        positionSec,
      }]);
    }

    case PLAYBACK_SESSION_EVENTS.READY: {
      if (status !== PLAYBACK_STATES.PREPARING && status !== PLAYBACK_STATES.RETRYING) {
        return reject(current, `invalid-transition:${status}->ready`);
      }
      const explicitDuration = toNonNegativeNumber(data.durationSec, 0);
      const durationSec = explicitDuration > 0 ? explicitDuration : current.durationSec;
      return accept(current, {
        status: PLAYBACK_STATES.READY,
        errorCode: '',
        resumeStatus: '',
        durationSec,
        positionSec: clampPlaybackPosition(current.positionSec, durationSec),
      });
    }

    case PLAYBACK_SESSION_EVENTS.PLAY: {
      if (status !== PLAYBACK_STATES.READY && status !== PLAYBACK_STATES.PAUSED) {
        return reject(current, `invalid-transition:${status}->play`);
      }
      return accept(current, { status: PLAYBACK_STATES.PLAYING, resumeStatus: '', errorCode: '' }, [{
        type: PLAYBACK_EFFECTS.REQUEST_PLAY,
        seriesId: current.seriesId,
        vid: current.vid,
        positionSec: current.positionSec,
        attempt: current.attempt,
      }]);
    }

    case PLAYBACK_SESSION_EVENTS.PLAYING: {
      const allowed = [PLAYBACK_STATES.PREPARING, PLAYBACK_STATES.READY, PLAYBACK_STATES.PLAYING, PLAYBACK_STATES.PAUSED, PLAYBACK_STATES.BUFFERING];
      if (!allowed.includes(status)) return reject(current, `invalid-transition:${status}->playing`);
      const explicitDuration = toNonNegativeNumber(data.durationSec, 0);
      const durationSec = explicitDuration > 0 ? explicitDuration : current.durationSec;
      const positionSec = data.positionSec === undefined
        ? current.positionSec
        : clampPlaybackPosition(data.positionSec, durationSec);
      return accept(current, { status: PLAYBACK_STATES.PLAYING, errorCode: '', resumeStatus: '', durationSec, positionSec });
    }

    case PLAYBACK_SESSION_EVENTS.PAUSE: {
      const allowed = [PLAYBACK_STATES.PLAYING, PLAYBACK_STATES.READY, PLAYBACK_STATES.BUFFERING];
      if (!allowed.includes(status)) return reject(current, `invalid-transition:${status}->pause`);
      return accept(current, { status: PLAYBACK_STATES.PAUSED, resumeStatus: '' }, [{
        type: PLAYBACK_EFFECTS.PAUSE_PLAYBACK,
        seriesId: current.seriesId,
        vid: current.vid,
        positionSec: current.positionSec,
      }]);
    }

    case PLAYBACK_SESSION_EVENTS.PAUSED: {
      const allowed = [PLAYBACK_STATES.PLAYING, PLAYBACK_STATES.PAUSED, PLAYBACK_STATES.BUFFERING, PLAYBACK_STATES.READY];
      if (!allowed.includes(status)) return reject(current, `invalid-transition:${status}->paused`);
      const positionSec = data.positionSec === undefined
        ? current.positionSec
        : clampPlaybackPosition(data.positionSec, current.durationSec);
      return accept(current, { status: PLAYBACK_STATES.PAUSED, resumeStatus: '', positionSec });
    }

    case PLAYBACK_SESSION_EVENTS.WAITING: {
      const allowed = [PLAYBACK_STATES.PLAYING, PLAYBACK_STATES.PAUSED, PLAYBACK_STATES.READY, PLAYBACK_STATES.BUFFERING];
      if (!allowed.includes(status)) return reject(current, `invalid-transition:${status}->waiting`);
      const resumeStatus = status === PLAYBACK_STATES.BUFFERING
        ? (current.resumeStatus || PLAYBACK_STATES.PLAYING)
        : status;
      return accept(current, { status: PLAYBACK_STATES.BUFFERING, resumeStatus, errorCode: '' });
    }

    case PLAYBACK_SESSION_EVENTS.BUFFERED: {
      if (status !== PLAYBACK_STATES.BUFFERING) return reject(current, `invalid-transition:${status}->buffered`);
      const resume = [PLAYBACK_STATES.PLAYING, PLAYBACK_STATES.PAUSED, PLAYBACK_STATES.READY].includes(current.resumeStatus)
        ? current.resumeStatus
        : PLAYBACK_STATES.PLAYING;
      return accept(current, { status: resume, resumeStatus: '' });
    }

    case PLAYBACK_SESSION_EVENTS.PROGRESS: {
      const allowed = [PLAYBACK_STATES.PREPARING, PLAYBACK_STATES.READY, PLAYBACK_STATES.PLAYING, PLAYBACK_STATES.PAUSED, PLAYBACK_STATES.BUFFERING];
      if (!allowed.includes(status)) return reject(current, `invalid-transition:${status}->progress`);
      const explicitDuration = toNonNegativeNumber(data.durationSec, 0);
      const durationSec = explicitDuration > 0 ? explicitDuration : current.durationSec;
      const positionSec = data.positionSec === undefined
        ? current.positionSec
        : clampPlaybackPosition(data.positionSec, durationSec);
      return accept(current, { durationSec, positionSec });
    }

    case PLAYBACK_SESSION_EVENTS.ENDED: {
      const allowed = [PLAYBACK_STATES.PLAYING, PLAYBACK_STATES.PAUSED, PLAYBACK_STATES.BUFFERING, PLAYBACK_STATES.READY, PLAYBACK_STATES.ENDED];
      if (!allowed.includes(status)) return reject(current, `invalid-transition:${status}->ended`);
      const effects = [];
      const hasNext = data.hasNext === true;
      if (current.autoNext && hasNext) {
        effects.push({
          type: PLAYBACK_EFFECTS.REQUEST_NEXT,
          seriesId: current.seriesId,
          vid: current.vid,
          vidIndex: current.vidIndex,
          nextVid: toIdString(data.nextVid),
        });
      }
      const positionSec = current.durationSec > 0 ? current.durationSec : current.positionSec;
      return accept(current, { status: PLAYBACK_STATES.ENDED, resumeStatus: '', positionSec }, effects);
    }

    case PLAYBACK_SESSION_EVENTS.ERROR: {
      const allowed = [
        PLAYBACK_STATES.PREPARING,
        PLAYBACK_STATES.READY,
        PLAYBACK_STATES.PLAYING,
        PLAYBACK_STATES.PAUSED,
        PLAYBACK_STATES.BUFFERING,
        PLAYBACK_STATES.RETRYING,
      ];
      if (!allowed.includes(status)) return reject(current, `invalid-transition:${status}->error`);
      const code = toText(firstDefined(data.code, data.errorCode), 64) || 'INTERNAL';
      const retryable = typeof data.retryable === 'boolean' ? data.retryable : RETRYABLE_PLAYBACK_CODES.includes(code);
      const maxAttempts = data.maxAttempts === undefined
        ? current.maxAttempts
        : toInteger(data.maxAttempts, { min: 1, max: 20, fallback: current.maxAttempts });
      const attempt = current.attempt + 1;
      if (retryable && attempt <= maxAttempts) {
        return accept(current, {
          status: PLAYBACK_STATES.RETRYING,
          attempt,
          maxAttempts,
          errorCode: code,
          resumeStatus: '',
        }, [{
          type: PLAYBACK_EFFECTS.SCHEDULE_RETRY,
          seriesId: current.seriesId,
          vid: current.vid,
          code,
          attempt,
          maxAttempts,
        }]);
      }
      return accept(current, {
        status: PLAYBACK_STATES.FAILED,
        attempt,
        maxAttempts,
        errorCode: code,
        resumeStatus: '',
      }, [{
        type: PLAYBACK_EFFECTS.NOTIFY_ERROR,
        seriesId: current.seriesId,
        vid: current.vid,
        code,
        retryable,
        attempt,
      }]);
    }

    case PLAYBACK_SESSION_EVENTS.RETRY: {
      if (status !== PLAYBACK_STATES.RETRYING) return reject(current, `invalid-transition:${status}->retry`);
      return accept(current, { status: PLAYBACK_STATES.PREPARING, errorCode: '', resumeStatus: '' }, [{
        type: PLAYBACK_EFFECTS.REQUEST_SOURCE,
        seriesId: current.seriesId,
        vid: current.vid,
        vidIndex: current.vidIndex,
        attempt: current.attempt,
        positionSec: current.positionSec,
      }]);
    }

    case PLAYBACK_SESSION_EVENTS.CANCEL: {
      const effects = ACTIVE_STATUSES.includes(status)
        ? [{ type: PLAYBACK_EFFECTS.STOP, seriesId: current.seriesId, vid: current.vid, reason: 'cancelled' }]
        : [];
      return accept(current, { status: PLAYBACK_STATES.CANCELLED, resumeStatus: '', errorCode: '' }, effects);
    }

    case PLAYBACK_SESSION_EVENTS.RESET: {
      const effects = ACTIVE_STATUSES.includes(status)
        ? [{ type: PLAYBACK_EFFECTS.STOP, seriesId: current.seriesId, vid: current.vid, reason: 'reset' }]
        : [];
      return accept(current, {
        status: PLAYBACK_STATES.IDLE,
        attempt: 0,
        errorCode: '',
        resumeStatus: '',
        positionSec: 0,
      }, effects);
    }

    case PLAYBACK_SESSION_EVENTS.SET_AUTO_NEXT: {
      const value = toBoolean(firstDefined(data.value, data.autoNext, data.auto_next));
      return accept(current, { autoNext: value });
    }

    default:
      return reject(current, `unknown-event:${type}`);
  }
}

/**
 * 选取下一集：按 vidIndex 数值升序（稳定：同序号按 vid 码点升序），返回输入数组中的原始分集对象。
 * 当前集不存在、已是最后一集、autoNext=false 或输入无效时返回 null。不修改 episodes。
 */
export function pickNextEpisode(episodes, currentVid, options = {}) {
  const autoNext = isRecord(options) && options.autoNext !== undefined ? options.autoNext : true;
  if (!autoNext) return null;
  if (!Array.isArray(episodes)) return null;
  const entries = [];
  for (let index = 0; index < episodes.length; index += 1) {
    const raw = episodes[index];
    if (!isRecord(raw)) continue;
    const normalized = normalizeEpisode(raw);
    if (!normalized.vid) continue;
    entries.push({ index, vid: normalized.vid, vidIndex: normalized.vidIndex, raw });
  }
  if (entries.length === 0) return null;
  entries.sort((a, b) => {
    if (a.vidIndex !== b.vidIndex) return a.vidIndex - b.vidIndex;
    if (a.vid !== b.vid) return a.vid < b.vid ? -1 : 1;
    return a.index - b.index;
  });
  const current = toIdString(currentVid);
  if (!current) return null;
  const position = entries.findIndex(entry => entry.vid === current);
  if (position < 0 || position === entries.length - 1) return null;
  return entries[position + 1].raw;
}

/**
 * 计算可续播位置（秒）：
 * - 无进度对象或 completed=true → 0；
 * - 否则取 positionSec（非负），在已知时长（优先使用参数 durationSec>0，否则 progress.durationSec）时
 *   裁剪到 [0, max(0, duration-1)]，并保留一位小数。
 */
export function computeResumePosition(progress, options = {}) {
  if (!isRecord(progress)) return 0;
  if (progress.completed === true) return 0;
  const explicitDuration = toNonNegativeNumber(isRecord(options) ? options.durationSec : 0, 0);
  const duration = explicitDuration > 0 ? explicitDuration : toNonNegativeNumber(progress.durationSec, 0);
  let position = toNonNegativeNumber(progress.positionSec, 0);
  if (duration > 0) position = Math.min(position, Math.max(0, duration - 1));
  position = Math.max(0, position);
  return Math.round(position * 10) / 10;
}
