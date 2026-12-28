// 共享核心测试：播放状态机、连播与续播（src/core/playback.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeResumePosition,
  createPlaybackState,
  pickNextEpisode,
  PLAYBACK_EFFECTS,
  PLAYBACK_SESSION_EVENTS,
  PLAYBACK_STATES,
  PLAYBACK_STATE_LIST,
  transitionPlayback,
} from '../playback.mjs';

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) freeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function playTo(state, event) {
  const result = transitionPlayback(state, event);
  assert.equal(result.accepted, true, `expected accepted for ${JSON.stringify(event)} from ${state.status}`);
  return result;
}

function fullPlay(seriesId = 's1', episode = { vid: 'v1', vidIndex: 1, durationSec: 100 }) {
  const start = createPlaybackState(seriesId, episode);
  return playTo(playTo(playTo(start, 'load').state, 'ready').state, 'play').state;
}

test('PLAYBACK_STATES 覆盖全部规范状态且被冻结', () => {
  assert.equal(Object.isFrozen(PLAYBACK_STATES), true);
  assert.deepEqual([...PLAYBACK_STATE_LIST].sort(), ['buffering', 'cancelled', 'ended', 'failed', 'idle', 'paused', 'playing', 'preparing', 'ready', 'retrying']);
  for (const key of Object.keys(PLAYBACK_STATES)) assert.equal(PLAYBACK_STATES[key], PLAYBACK_STATES[key].toLowerCase());
});

test('createPlaybackState：初始 idle，接受分集对象或 vid 字符串', () => {
  const state = createPlaybackState('s1', { vid: 'v3', vidIndex: 3, durationSec: 90 });
  assert.deepEqual(state, {
    seriesId: 's1',
    vid: 'v3',
    vidIndex: 3,
    status: 'idle',
    positionSec: 0,
    durationSec: 90,
    attempt: 0,
    maxAttempts: 3,
    autoNext: true,
    errorCode: '',
    resumeStatus: '',
    revision: 0,
  });
  const fromVid = createPlaybackState(7, 9);
  assert.equal(fromVid.seriesId, '7');
  assert.equal(fromVid.vid, '9');
  assert.equal(createPlaybackState('s', { vid: 'v' }, { autoNext: false, maxAttempts: 5 }).autoNext, false);
  assert.equal(createPlaybackState('s', { vid: 'v' }, { autoNext: false, maxAttempts: 5 }).maxAttempts, 5);
  assert.equal(createPlaybackState('s').status, 'idle');
  assert.equal(createPlaybackState('s', 'v').vid, 'v');
});

test('正常播放链路：idle→preparing→ready→playing→paused→playing→ended，并产生指令', () => {
  let state = createPlaybackState('s1', { vid: 'v1', vidIndex: 1, durationSec: 100 });
  let result = playTo(state, { type: 'load', positionSec: 12 });
  assert.equal(result.state.status, PLAYBACK_STATES.PREPARING);
  assert.equal(result.state.revision, 1);
  assert.deepEqual(result.effects, [{ type: PLAYBACK_EFFECTS.REQUEST_SOURCE, seriesId: 's1', vid: 'v1', vidIndex: 1, attempt: 0, positionSec: 12 }]);
  state = result.state;

  result = playTo(state, { type: 'ready', durationSec: 120 });
  assert.equal(result.state.status, PLAYBACK_STATES.READY);
  assert.equal(result.state.durationSec, 120);
  assert.deepEqual(result.effects, []);

  result = playTo(result.state, 'play');
  assert.equal(result.state.status, PLAYBACK_STATES.PLAYING);
  assert.deepEqual(result.effects, [{ type: PLAYBACK_EFFECTS.REQUEST_PLAY, seriesId: 's1', vid: 'v1', positionSec: 12, attempt: 0 }]);

  result = playTo(result.state, { type: 'progress', positionSec: 130 });
  assert.equal(result.state.positionSec, 120);
  result = playTo(result.state, { type: 'pause' });
  assert.equal(result.state.status, PLAYBACK_STATES.PAUSED);
  assert.equal(result.effects[0].type, PLAYBACK_EFFECTS.PAUSE_PLAYBACK);

  result = playTo(result.state, { type: 'paused', positionSec: 60 });
  assert.equal(result.state.status, PLAYBACK_STATES.PAUSED);
  assert.equal(result.state.positionSec, 60);

  result = playTo(result.state, 'play');
  assert.equal(result.state.status, PLAYBACK_STATES.PLAYING);

  result = playTo(result.state, { type: 'ended', hasNext: false });
  assert.equal(result.state.status, PLAYBACK_STATES.ENDED);
  assert.equal(result.state.positionSec, 120);
  assert.deepEqual(result.effects, []);
});

test('ended + autoNext + hasNext 产生 request-next；autoNext=false 不产生', () => {
  const playing = fullPlay();
  const result = playTo(playing, { type: 'ended', hasNext: true, nextVid: 'v2' });
  assert.equal(result.state.status, PLAYBACK_STATES.ENDED);
  assert.deepEqual(result.effects, [{ type: PLAYBACK_EFFECTS.REQUEST_NEXT, seriesId: 's1', vid: 'v1', vidIndex: 1, nextVid: 'v2' }]);

  const noAuto = fullPlay('s1');
  const disabled = playTo(noAuto, { type: 'set-auto-next', value: false });
  assert.equal(disabled.state.autoNext, false);
  assert.deepEqual(disabled.effects, []);
  const ended = playTo(disabled.state, { type: 'ended', hasNext: true });
  assert.deepEqual(ended.effects, []);

  const noNext = playTo(playing, 'ended');
  assert.deepEqual(noNext.effects, []);
});

test('缓冲：playing→buffering→playing，保留缓冲前状态；暂停中缓冲恢复为 paused', () => {
  const playing = fullPlay();
  let result = playTo(playing, 'waiting');
  assert.equal(result.state.status, PLAYBACK_STATES.BUFFERING);
  assert.equal(result.state.resumeStatus, 'playing');
  assert.deepEqual(result.effects, []);

  result = playTo(result.state, { type: 'buffered' });
  assert.equal(result.state.status, PLAYBACK_STATES.PLAYING);
  assert.equal(result.state.resumeStatus, '');
  assert.deepEqual(result.effects, []);

  const paused = playTo(playing, 'pause').state;
  result = playTo(paused, { type: 'waiting' });
  assert.equal(result.state.status, PLAYBACK_STATES.BUFFERING);
  assert.equal(result.state.resumeStatus, 'paused');
  result = playTo(result.state, 'buffered');
  assert.equal(result.state.status, PLAYBACK_STATES.PAUSED);
  // buffered 前未经过 waiting 属于非法迁移
  const invalid = transitionPlayback(playing, 'buffered');
  assert.equal(invalid.accepted, false);
  assert.equal(invalid.state.status, PLAYBACK_STATES.PLAYING);
});

test('可重试错误：retrying→retry→preparing，达最大次数后 failed', () => {
  const playing = fullPlay();
  const first = playTo(playing, { type: 'error', code: 'NETWORK_ERROR', retryable: true });
  assert.equal(first.state.status, PLAYBACK_STATES.RETRYING);
  assert.equal(first.state.attempt, 1);
  assert.equal(first.state.errorCode, 'NETWORK_ERROR');
  assert.deepEqual(first.effects, [{ type: PLAYBACK_EFFECTS.SCHEDULE_RETRY, seriesId: 's1', vid: 'v1', code: 'NETWORK_ERROR', attempt: 1, maxAttempts: 3 }]);

  const retry = playTo(first.state, 'retry');
  assert.equal(retry.state.status, PLAYBACK_STATES.PREPARING);
  assert.equal(retry.state.errorCode, '');
  assert.equal(retry.state.attempt, 1);
  assert.equal(retry.effects[0].type, PLAYBACK_EFFECTS.REQUEST_SOURCE);
  assert.equal(retry.effects[0].attempt, 1);

  let state = playTo(retry.state, 'ready').state;
  state = playTo(state, { type: 'error', code: 'TIMEOUT' }).state;
  assert.equal(state.status, PLAYBACK_STATES.RETRYING);
  assert.equal(state.attempt, 2);
  state = playTo(state, 'retry').state;
  state = playTo(state, { type: 'error', code: 'TIMEOUT' }).state;
  assert.equal(state.status, PLAYBACK_STATES.RETRYING);
  assert.equal(state.attempt, 3);
  state = playTo(state, 'retry').state;
  const finalError = playTo(state, { type: 'error', code: 'UPSTREAM_ERROR' });
  assert.equal(finalError.state.status, PLAYBACK_STATES.FAILED);
  assert.equal(finalError.state.attempt, 4);
  assert.deepEqual(finalError.effects, [{ type: PLAYBACK_EFFECTS.NOTIFY_ERROR, seriesId: 's1', vid: 'v1', code: 'UPSTREAM_ERROR', retryable: true, attempt: 4 }]);
  // failed 之后 error 属于非法迁移
  assert.equal(transitionPlayback(finalError.state, { type: 'error', code: 'X' }).accepted, false);
});

test('不可重试错误直接 failed；未知错误码不可重试；retryable 显式布尔优先', () => {
  const playing = fullPlay();
  const fatal = playTo(playing, { type: 'error', code: 'QUALITY_UNAVAILABLE' });
  assert.equal(fatal.state.status, PLAYBACK_STATES.FAILED);
  assert.equal(fatal.state.errorCode, 'QUALITY_UNAVAILABLE');
  assert.equal(fatal.effects[0].retryable, false);
  const unknown = playTo(playing, { type: 'error', code: 'SOMETHING_NEW' });
  assert.equal(unknown.state.status, PLAYBACK_STATES.FAILED);
  const forced = playTo(playing, { type: 'error', code: 'CUSTOM', retryable: true, maxAttempts: 1 });
  assert.equal(forced.state.status, PLAYBACK_STATES.RETRYING);
  assert.equal(forced.state.maxAttempts, 1);
  const empty = playTo(playing, { type: 'error' });
  assert.equal(empty.state.errorCode, 'INTERNAL');
});

test('cancel 幂等且仅从活动状态产生 stop；reset 回到 idle 并清空位置', () => {
  const playing = fullPlay();
  const cancelled = playTo(playing, 'cancel');
  assert.equal(cancelled.state.status, PLAYBACK_STATES.CANCELLED);
  assert.deepEqual(cancelled.effects, [{ type: PLAYBACK_EFFECTS.STOP, seriesId: 's1', vid: 'v1', reason: 'cancelled' }]);
  const again = playTo(cancelled.state, 'cancel');
  assert.equal(again.state.status, PLAYBACK_STATES.CANCELLED);
  assert.deepEqual(again.effects, []);
  const fromIdle = playTo(createPlaybackState('s'), 'cancel');
  assert.equal(fromIdle.state.status, PLAYBACK_STATES.CANCELLED);
  assert.deepEqual(fromIdle.effects, []);

  const reset = playTo(playing, 'reset');
  assert.equal(reset.state.status, PLAYBACK_STATES.IDLE);
  assert.equal(reset.state.positionSec, 0);
  assert.equal(reset.state.attempt, 0);
  assert.equal(reset.effects[0].type, PLAYBACK_EFFECTS.STOP);
  const resetIdle = playTo(reset.state, 'reset');
  assert.deepEqual(resetIdle.effects, []);
});

test('load 可切换分集并重置尝试次数；未指定新集时沿用当前分集时长', () => {
  let state = fullPlay('s1', { vid: 'v1', vidIndex: 1, durationSec: 100 });
  state = playTo(state, { type: 'progress', positionSec: 40 }).state;
  const switched = playTo(state, { type: 'load', episode: { vid: 2, vidIndex: 2, durationSec: 80 }, positionSec: 500 });
  assert.equal(switched.state.vid, '2');
  assert.equal(switched.state.vidIndex, 2);
  assert.equal(switched.state.durationSec, 80);
  assert.equal(switched.state.positionSec, 80);
  assert.equal(switched.state.attempt, 0);
  assert.equal(switched.effects[0].vid, '2');

  const reload = playTo(state, 'load');
  assert.equal(reload.state.vid, 'v1');
  assert.equal(reload.state.durationSec, 100);
  assert.equal(reload.state.positionSec, 0);

  const withVid = playTo(state, { type: 'load', vid: 'v9' });
  assert.equal(withVid.state.vid, 'v9');
  assert.equal(withVid.state.durationSec, 0); // 新集且未提供时长
});

test('非法与未知事件：确定性拒绝、不改变状态、不改入参、revision 不变', () => {
  const idle = freeze(createPlaybackState('s1', { vid: 'v1' }));
  const cases = [
    [idle, 'play'],
    [idle, 'ready'],
    [idle, 'pause'],
    [idle, 'retry'],
    [idle, 'ended'],
    [idle, 'buffered'],
    [idle, { type: 'error', code: 'NETWORK_ERROR' }],
    [idle, 'no-such-event'],
    [idle, null],
    [idle, {}],
  ];
  for (const [state, event] of cases) {
    const result = transitionPlayback(state, event);
    assert.equal(result.accepted, false, JSON.stringify(event));
    assert.deepEqual(result.effects, []);
    assert.equal(result.state.status, state.status);
    assert.equal(result.state.revision, state.revision);
    assert.notEqual(result.state, state);
    assert.equal(typeof result.reason, 'string');
  }
  const playing = freeze(fullPlay());
  for (const event of ['ready', 'retry', 'buffered']) {
    const result = transitionPlayback(playing, event);
    assert.equal(result.accepted, false);
    assert.equal(result.state.status, 'playing');
  }
  // invalid state 输入也不抛异常
  assert.equal(transitionPlayback(null, 'play').accepted, false);
  assert.equal(transitionPlayback('x', 'play').accepted, false);
  assert.equal(transitionPlayback({}, 'play').state.status, 'idle');
});

test('playing 事件兼容自动播放与确认；重复 playing 幂等', () => {
  let state = playTo(playTo(createPlaybackState('s1', { vid: 'v1' }), 'load').state, { type: 'playing', durationSec: 50, positionSec: 5 }).state;
  assert.equal(state.status, 'playing');
  assert.equal(state.durationSec, 50);
  assert.equal(state.positionSec, 5);
  const again = playTo(state, 'playing');
  assert.equal(again.state.status, 'playing');
  assert.equal(again.state.revision, state.revision + 1);
  const fromPaused = playTo(playTo(state, 'pause').state, 'playing');
  assert.equal(fromPaused.state.status, 'playing');
});

test('纯函数与确定性：相同输入产生深相等结果；状态机不读取系统时间', () => {
  const state = freeze(createPlaybackState('s1', { vid: 'v1', vidIndex: 1, durationSec: 10 }));
  const a = transitionPlayback(state, 'load');
  const b = transitionPlayback(state, 'load');
  assert.deepEqual(a, b);
  assert.notEqual(a.state, b.state);
  assert.equal(state.status, 'idle');
  assert.equal('now' in a.state, false);
  assert.equal('updatedAt' in a.state, false);
  // 事件对象不被修改
  const event = freeze({ type: 'load', positionSec: 3, vid: 'v2' });
  const result = transitionPlayback(state, event);
  assert.equal(result.state.vid, 'v2');
  assert.equal(event.positionSec, 3);
});

test('pickNextEpisode：按 vidIndex 数值排序而非字符串，返回原始对象', () => {
  const episodes = [
    { vid: 'v10', vidIndex: 10, title: '第10集', extra: 'keep' },
    { vid: 'v2', vidIndex: 2, title: '第2集' },
    { vid: 'v1', vidIndex: 1, title: '第1集' },
    { vid: 'v9', vidIndex: 9, title: '第9集' },
  ];
  const snapshot = freeze(episodes.map(episode => ({ ...episode })));
  assert.equal(pickNextEpisode(snapshot, 'v1').vid, 'v2');
  assert.equal(pickNextEpisode(snapshot, 'v2').vid, 'v9');
  assert.equal(pickNextEpisode(snapshot, 'v9').vid, 'v10');
  assert.equal(pickNextEpisode(snapshot, 'v10'), null);
  assert.equal(pickNextEpisode(snapshot, 'v9'), snapshot[0]);
  assert.equal(pickNextEpisode(snapshot, 'v2', { autoNext: false }), null);
  assert.equal(pickNextEpisode(snapshot, 'missing'), null);
  assert.equal(pickNextEpisode(snapshot, ''), null);
  assert.equal(pickNextEpisode(null, 'v1'), null);
  assert.equal(pickNextEpisode([], 'v1'), null);
  assert.equal(pickNextEpisode([{ vid: 1, vidIndex: '0' }, { vid: 2, vidIndex: '1' }], '1').vid, 2);
  // 同 vidIndex 时按 vid 码点升序稳定
  const tie = [{ vid: 'b', vidIndex: 1 }, { vid: 'a', vidIndex: 1 }, { vid: 'c', vidIndex: 1 }];
  assert.equal(pickNextEpisode(tie, 'a').vid, 'b');
  assert.equal(pickNextEpisode(tie, 'b').vid, 'c');
  assert.equal(pickNextEpisode(tie, 'c'), null);
});

test('computeResumePosition：completed/无进度为 0，位置按 duration-1 裁剪并保留一位小数', () => {
  assert.equal(computeResumePosition(null), 0);
  assert.equal(computeResumePosition(undefined), 0);
  assert.equal(computeResumePosition('x'), 0);
  assert.equal(computeResumePosition({}), 0);
  assert.equal(computeResumePosition({ positionSec: 30, durationSec: 100, completed: false }), 30);
  assert.equal(computeResumePosition({ positionSec: 30, durationSec: 100, completed: true }), 0);
  assert.equal(computeResumePosition({ positionSec: 30, durationSec: 100 }, { durationSec: 10 }), 9);
  assert.equal(computeResumePosition({ positionSec: 30, durationSec: 0 }, { durationSec: 20 }), 19);
  assert.equal(computeResumePosition({ positionSec: 99.99, durationSec: 100 }), 99);
  assert.equal(computeResumePosition({ positionSec: 12.345, durationSec: 100 }), 12.3);
  assert.equal(computeResumePosition({ positionSec: -5, durationSec: 100 }), 0);
  assert.equal(computeResumePosition({ positionSec: 20 }), 20);
  assert.equal(computeResumePosition({ positionSec: 20, durationSec: 0.4 }), 0);
  assert.equal(computeResumePosition({ positionSec: 'bad', durationSec: 100 }), 0);
  assert.equal(computeResumePosition(freeze({ positionSec: 50, durationSec: 100 })), 50);
  assert.equal(PLAYBACK_SESSION_EVENTS.ERROR, 'error');
});
