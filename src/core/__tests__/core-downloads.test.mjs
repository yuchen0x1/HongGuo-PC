// 共享核心测试：下载任务状态机、重试退避、并发槽规划与字段校验（src/core/downloads.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_DOWNLOAD_MAX_ATTEMPTS,
  DOWNLOAD_EFFECTS,
  DOWNLOAD_EVENTS,
  DOWNLOAD_STATUSES,
  downloadRetryDelay,
  isTerminalDownloadStatus,
  planDownloadRetry,
  planDownloadSlots,
  shouldRetryDownload,
  transitionDownload,
  validateDownloadTask,
} from '../downloads.mjs';
import { normalizeDownloadTask } from '../models.mjs';

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) freeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

const baseTask = Object.freeze({ id: 'task-1', seriesId: 's1', episodeVid: 'v1', vidIndex: 1, title: '第1集', quality: '720p', status: 'pending', attempts: 0, createdAt: 100, updatedAt: 100 });

function apply(result) {
  assert.equal(result.accepted, true, result.reason);
  return result;
}

test('DOWNLOAD_STATUSES / DOWNLOAD_EVENTS / DOWNLOAD_EFFECTS 常量', () => {
  assert.deepEqual(Object.values(DOWNLOAD_STATUSES).sort(), ['cancelled', 'completed', 'downloading', 'failed', 'paused', 'pending']);
  assert.equal(DOWNLOAD_EVENTS.START, 'start');
  assert.equal(DOWNLOAD_EFFECTS.RUN_TASK, 'run-task');
});

test('完整下载链路：pending→downloading→progress→complete', () => {
  let result = apply(transitionDownload(baseTask, 'start'));
  assert.equal(result.task.status, 'downloading');
  assert.equal(result.task.attempts, 1);
  assert.deepEqual(result.effects, [{ type: 'run-task', taskId: 'task-1', seriesId: 's1', episodeVid: 'v1', quality: '720p', destination: '', attempt: 1 }]);
  let task = result.task;

  result = apply(transitionDownload(task, { type: 'progress', progress: 42.555, receivedBytes: 425, totalBytes: 1000, at: 200 }));
  assert.equal(result.task.progress, 42.56);
  assert.deepEqual(result.task.bytes, { received: 425, total: 1000 });
  assert.equal(result.task.updatedAt, 200);
  assert.deepEqual(result.effects, []);
  task = result.task;

  result = apply(transitionDownload(task, { type: 'progress', bytes: { received: 500, total: 1000 } }));
  assert.equal(result.task.progress, 50);
  task = result.task;

  result = apply(transitionDownload(task, { type: 'progress', receivedBytes: 1200, totalBytes: 1000 }));
  assert.equal(result.task.progress, 100);
  assert.deepEqual(result.task.bytes, { received: 1000, total: 1000 });
  task = result.task;

  result = apply(transitionDownload(task, { type: 'complete', totalBytes: 1000, at: 300 }));
  assert.equal(result.task.status, 'completed');
  assert.equal(result.task.progress, 100);
  assert.deepEqual(result.task.bytes, { received: 1000, total: 1000 });
  assert.equal(result.task.updatedAt, 300);
  // 重复 complete 幂等
  const again = apply(transitionDownload(result.task, 'complete'));
  assert.equal(again.task.status, 'completed');
  assert.deepEqual(again.effects, []);
});

test('暂停/恢复/取消/失败/重试 的合法迁移与效果', () => {
  const downloading = apply(transitionDownload(baseTask, 'start')).task;
  const paused = apply(transitionDownload(downloading, 'pause'));
  assert.equal(paused.task.status, 'paused');
  assert.deepEqual(paused.effects, [{ type: 'halt-task', taskId: 'task-1', reason: 'paused' }]);

  const resumed = apply(transitionDownload(paused.task, 'resume'));
  assert.equal(resumed.task.status, 'pending');
  assert.deepEqual(resumed.effects, []);

  // pending 也可直接暂停，但无运行中资源，不产生 halt-task
  const pausedPending = apply(transitionDownload(baseTask, 'pause'));
  assert.equal(pausedPending.task.status, 'paused');
  assert.deepEqual(pausedPending.effects, []);

  const failed = apply(transitionDownload(downloading, { type: 'fail', code: 'NETWORK_ERROR', at: 500 }));
  assert.equal(failed.task.status, 'failed');
  assert.equal(failed.task.errorCode, 'NETWORK_ERROR');
  assert.equal(failed.task.updatedAt, 500);

  const retried = apply(transitionDownload(failed.task, 'retry'));
  assert.equal(retried.task.status, 'pending');
  assert.equal(retried.task.errorCode, '');
  assert.equal(retried.task.attempts, 1);
  assert.deepEqual(retried.effects, []);

  const cancelled = apply(transitionDownload(downloading, 'cancel'));
  assert.equal(cancelled.task.status, 'cancelled');
  assert.deepEqual(cancelled.effects, [{ type: 'halt-task', taskId: 'task-1', reason: 'cancelled' }]);
  const cancelAgain = apply(transitionDownload(cancelled.task, 'cancel'));
  assert.deepEqual(cancelAgain.effects, []);

  // cancelled 可重新排队
  assert.equal(apply(transitionDownload(cancelled.task, 'retry')).task.status, 'pending');
  // 失败时缺省错误码为 INTERNAL
  assert.equal(apply(transitionDownload(downloading, 'fail')).task.errorCode, 'INTERNAL');
});

test('remove 置墓碑并产生效果；墓碑后仅接受幂等 remove', () => {
  const downloading = apply(transitionDownload(baseTask, 'start')).task;
  const removed = apply(transitionDownload(downloading, 'remove'));
  assert.equal(removed.task.tombstone, true);
  assert.equal(removed.task.status, 'cancelled');
  assert.equal(removed.task.updatedAt, 100, '未提供 at 时保留原 updatedAt，不读取系统时间');
  assert.deepEqual(removed.effects.map(effect => effect.type), ['halt-task', 'remove-task']);

  const removedCompleted = apply(transitionDownload({ ...baseTask, status: 'completed', progress: 100 }, 'remove'));
  assert.equal(removedCompleted.task.tombstone, true);
  assert.equal(removedCompleted.task.status, 'completed');
  assert.deepEqual(removedCompleted.effects.map(effect => effect.type), ['remove-task']);

  for (const event of ['start', 'progress', 'pause', 'complete', 'fail', 'retry', 'cancel']) {
    const rejected = transitionDownload(removed.task, event);
    assert.equal(rejected.accepted, false, event);
    assert.equal(rejected.task.tombstone, true);
  }
  const idempotent = transitionDownload(removed.task, 'remove');
  assert.equal(idempotent.accepted, true);
  assert.deepEqual(idempotent.effects, []);
});

test('remove 事件顶层 at 字段被采纳为 updatedAt', () => {
  const removed = apply(transitionDownload(baseTask, { type: 'remove', at: 900 }));
  assert.equal(removed.task.updatedAt, 900);
  assert.equal(removed.task.status, 'cancelled');
  assert.deepEqual(removed.effects.map(effect => effect.type), ['remove-task']);
});

test('非法迁移：不改状态、不改入参、effects 为空并给出原因', () => {
  const downloading = apply(transitionDownload(baseTask, 'start')).task;
  const completed = apply(transitionDownload(downloading, 'complete')).task;
  const cases = [
    [baseTask, 'complete'],
    [baseTask, 'progress'],
    [baseTask, 'resume'],
    [baseTask, 'bogus'],
    [baseTask, null],
    [downloading, 'start'],
    [downloading, 'resume'],
    [downloading, 'retry'],
    [completed, 'start'],
    [completed, 'cancel'],
    [completed, 'pause'],
    [completed, 'fail'],
    [{ ...baseTask, status: 'paused' }, 'start'],
    [{ ...baseTask, status: 'paused' }, 'complete'],
    [{ ...baseTask, status: 'failed' }, 'start'],
    [{ ...baseTask, status: 'cancelled' }, 'start'],
  ];
  for (const [task, event] of cases) {
    const result = transitionDownload(task, event);
    assert.equal(result.accepted, false, `${task.status} + ${JSON.stringify(event)}`);
    assert.deepEqual(result.effects, []);
    assert.equal(result.task.status, normalizeDownloadTask(task).status);
    assert.notEqual(result.task, task);
    assert.equal(typeof result.reason, 'string');
    assert.ok(result.accepted === false);
  }
  const frozen = freeze({ ...baseTask });
  const result = transitionDownload(frozen, 'start');
  assert.equal(result.task.status, 'downloading');
  assert.equal(frozen.status, 'pending');
  assert.equal(transitionDownload(null, 'start').accepted, false);
});

test('downloadRetryDelay：指数退避 + 确定性抖动 + 上限', () => {
  const base = downloadRetryDelay('task-1', 1);
  assert.equal(base, downloadRetryDelay('task-1', 1));
  assert.ok(base >= 500 && base <= 1000, `attempt1 应在 [500,1000]，实际 ${base}`);
  const second = downloadRetryDelay('task-1', 2);
  assert.ok(second >= 1000 && second <= 2000, `attempt2 应在 [1000,2000]，实际 ${second}`);
  const third = downloadRetryDelay('task-1', 3);
  assert.ok(third >= 2000 && third <= 4000);
  const far = downloadRetryDelay('task-1', 30);
  assert.ok(far >= 30000 && far <= 60000, `应被上限 60000 截断，实际 ${far}`);
  assert.equal(downloadRetryDelay('task-1', 30, { maxDelayMs: 5000 }) <= 5000, true);
  assert.equal(downloadRetryDelay('task-1', 1, { baseDelayMs: 0 }), 0);
  assert.equal(downloadRetryDelay('task-1', 0), downloadRetryDelay('task-1', 1));
  assert.ok(Number.isInteger(base));
  const sample = new Set();
  for (let index = 0; index < 20; index += 1) sample.add(downloadRetryDelay(`task-${index}`, 3));
  assert.ok(sample.size > 1, '不同任务 id 应产生不同抖动');
  assert.equal(downloadRetryDelay('', 2), downloadRetryDelay('', 2));
});

test('planDownloadRetry / shouldRetryDownload：错误码、最大次数与状态约束', () => {
  const failed = { ...baseTask, status: 'failed', attempts: 1, errorCode: 'NETWORK_ERROR' };
  const plan = planDownloadRetry(failed);
  assert.equal(plan.retry, true);
  assert.equal(plan.attempt, 2);
  assert.equal(plan.failedAttempts, 1);
  assert.equal(plan.maxAttempts, DEFAULT_DOWNLOAD_MAX_ATTEMPTS);
  assert.equal(plan.reason, 'RETRY');
  assert.equal(plan.delayMs, downloadRetryDelay('task-1', 1));
  assert.equal(shouldRetryDownload(failed), true);

  const exhausted = planDownloadRetry({ ...failed, attempts: 3 });
  assert.equal(exhausted.retry, false);
  assert.equal(exhausted.delayMs, 0);
  assert.equal(exhausted.reason, 'MAX_ATTEMPTS');
  assert.equal(shouldRetryDownload({ ...failed, attempts: 3 }), false);
  assert.equal(planDownloadRetry({ ...failed, attempts: 2 }, { maxAttempts: 2 }).reason, 'MAX_ATTEMPTS');

  assert.equal(planDownloadRetry({ ...failed, errorCode: 'VALIDATION_ERROR' }).reason, 'NON_RETRYABLE_ERROR');
  assert.equal(planDownloadRetry({ ...failed, errorCode: 'QUALITY_UNAVAILABLE' }).retry, false);
  assert.equal(planDownloadRetry({ ...failed, errorCode: 'RATE_LIMITED' }).retry, true);
  assert.equal(planDownloadRetry({ ...failed, errorCode: '' }).retry, true);
  assert.equal(planDownloadRetry({ ...failed, errorCode: 'SOME_NEW_ERROR' }).retry, true);

  assert.equal(planDownloadRetry({ ...baseTask, status: 'downloading' }).reason, 'NOT_FAILED');
  assert.equal(planDownloadRetry({ ...failed, tombstone: true }).reason, 'TOMBSTONE');
  assert.equal(planDownloadRetry(null).reason, 'INVALID_TASK');
  assert.equal(planDownloadRetry('x').retry, false);
  // 达到上限的失败任务仍可通过手动 retry 重新排队（由状态机决定，不由此处判断）
  assert.equal(apply(transitionDownload({ ...failed, status: 'failed', attempts: 3 }, 'retry')).task.status, 'pending');
});

test('planDownloadSlots：并发槽、稳定排序、忽略墓碑与已完成任务', () => {
  const tasks = [
    { id: 'a', status: 'downloading', createdAt: 1 },
    { id: 'b', status: 'pending', createdAt: 30 },
    { id: 'c', status: 'pending', createdAt: 10 },
    { id: 'd', status: 'pending', createdAt: 20 },
    { id: 'e', status: 'pending', createdAt: 10, tombstone: true },
    { id: 'f', status: 'completed', createdAt: 5 },
    { id: 'g', status: 'paused', createdAt: 6 },
    { id: 'h', status: 'pending', createdAt: 10 },
  ];
  const snapshot = freeze(tasks.map(task => ({ ...task })));
  const plan = planDownloadSlots(snapshot, { concurrency: 3 });
  assert.equal(plan.concurrency, 3);
  assert.equal(plan.activeCount, 1);
  assert.equal(plan.freeSlots, 2);
  assert.deepEqual(plan.start, ['c', 'h']);
  assert.deepEqual(plan.waiting, ['d', 'b']);
  assert.equal(plan.pendingCount, 4);
  assert.deepEqual(planDownloadSlots(snapshot, { concurrency: 3 }), plan);

  const noFree = planDownloadSlots(snapshot, { concurrency: 1 });
  assert.equal(noFree.freeSlots, 0);
  assert.deepEqual(noFree.start, []);
  assert.deepEqual(noFree.waiting, ['c', 'h', 'd', 'b']);

  const unlimited = planDownloadSlots(snapshot, { concurrency: 10 });
  assert.deepEqual(unlimited.start, ['c', 'h', 'd', 'b']);
  assert.deepEqual(unlimited.waiting, []);

  const defaults = planDownloadSlots([{ id: 'x', status: 'pending' }]);
  assert.equal(defaults.concurrency, 2);
  assert.deepEqual(defaults.start, ['x']);
  assert.deepEqual(planDownloadSlots(null), { concurrency: 2, activeCount: 0, freeSlots: 2, start: [], waiting: [], pendingCount: 0 });
  assert.equal(planDownloadSlots([], { concurrency: 999 }).concurrency, 64);
  assert.equal(planDownloadSlots([], { concurrency: -3 }).freeSlots, 0);
  // 无 id 的 pending 任务不进入调度
  assert.deepEqual(planDownloadSlots([{ status: 'pending' }], { concurrency: 1 }).start, []);
  // 重复 id 只调度一次
  assert.deepEqual(planDownloadSlots([{ id: 'dup', status: 'pending', createdAt: 1 }, { id: 'dup', status: 'pending', createdAt: 2 }], { concurrency: 5 }).start, ['dup']);
});

test('validateDownloadTask：合法任务通过，字段错误逐项报告且不抛异常', () => {
  const valid = validateDownloadTask({ ...baseTask, progress: 0, bytes: { received: 0, total: 0 }, tombstone: false });
  assert.deepEqual(valid, { valid: true, errors: [] });
  assert.equal(validateDownloadTask({ id: 't', seriesId: 's', episodeVid: 'v', quality: '1080P', status: 'stopped', progress: 100 }).valid, true);
  assert.equal(validateDownloadTask({ id: 1, seriesId: 2, episodeVid: 3 }).valid, true);
  const invalid = validateDownloadTask({
    id: '',
    seriesId: null,
    quality: '4k',
    status: 'weird',
    progress: 150,
    bytes: { received: 300, total: 200 },
    attempts: -1,
    createdAt: -5,
    tombstone: 'yes',
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.some(error => error.startsWith('id')));
  assert.ok(invalid.errors.some(error => error.startsWith('seriesId')));
  assert.ok(invalid.errors.some(error => error.startsWith('episodeVid')));
  assert.ok(invalid.errors.some(error => error.startsWith('quality')));
  assert.ok(invalid.errors.some(error => error.startsWith('status')));
  assert.ok(invalid.errors.some(error => error.startsWith('progress')));
  assert.ok(invalid.errors.some(error => error.startsWith('bytes')));
  assert.ok(invalid.errors.some(error => error.startsWith('attempts')));
  assert.ok(invalid.errors.some(error => error.startsWith('createdAt')));
  assert.ok(invalid.errors.some(error => error.startsWith('tombstone')));
  assert.equal(invalid.errors.length, 10);
  assert.equal(validateDownloadTask(null).valid, false);
  assert.equal(validateDownloadTask({ ...baseTask, bytes: 100, receivedBytes: 200, totalBytes: 100 }).valid, false);
  assert.equal(validateDownloadTask({ ...baseTask, progress: '50' }).valid, false);
  assert.equal(validateDownloadTask({ ...baseTask, bytes: 100 }).valid, true);
});

test('isTerminalDownloadStatus 与模型默认值', () => {
  assert.equal(isTerminalDownloadStatus('completed'), true);
  assert.equal(isTerminalDownloadStatus('cancelled'), true);
  assert.equal(isTerminalDownloadStatus('stopped'), false);
  assert.equal(isTerminalDownloadStatus('downloading'), false);
  assert.equal(isTerminalDownloadStatus(undefined), false);
  assert.equal(normalizeDownloadTask({}).tombstone, false);
});
