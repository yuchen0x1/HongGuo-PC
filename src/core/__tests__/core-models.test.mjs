// 共享核心测试：实体归一化与稳定 ID（src/core/models.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PROGRESS_INTENT,
  DOWNLOAD_STATUSES,
  episodeKey,
  libraryEntityId,
  normalizeDeviceInfo,
  normalizeDownloadStatus,
  normalizeDownloadTask,
  normalizeEpisode,
  normalizeLibraryItem,
  normalizePlaybackProgress,
  normalizeProgressIntent,
  normalizeSeries,
  normalizeSourceDescriptor,
  normalizeUserSettings,
  normalizeWatchHistoryEntry,
  progressEntityId,
  resumePointerEntityId,
  toBoolean,
  toIdString,
  toInteger,
  toTimestamp,
  watchEntityId,
} from '../models.mjs';
import { DEFAULT_SETTINGS } from '../settings.mjs';

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

test('实体 ID 函数：稳定字符串化并保持前缀约定', () => {
  assert.equal(episodeKey('1001', '2002'), 'series:1001:episode:2002');
  assert.equal(episodeKey(1001, 2002), 'series:1001:episode:2002');
  assert.equal(progressEntityId('s', 'v'), episodeKey('s', 'v'));
  assert.equal(resumePointerEntityId(42), 'series:42:resume');
  assert.equal(libraryEntityId(42), 'library:42');
  assert.equal(watchEntityId('7', '9'), 'watch:7:9');
  assert.equal(watchEntityId(7, 9), 'watch:7:9');
  assert.equal(episodeKey(undefined, null), 'series::episode:');
  assert.equal(episodeKey(9007199254740993n, 1), 'series:9007199254740993:episode:1');
});

test('基础转换工具：字符串、布尔、整数、时间戳', () => {
  assert.equal(toIdString(' 12 '), '12');
  assert.equal(toIdString(12), '12');
  assert.equal(toIdString(NaN), '');
  assert.equal(toIdString({}), '');
  assert.equal(toBoolean('false'), false);
  assert.equal(toBoolean('yes'), true);
  assert.equal(toBoolean(0), false);
  assert.equal(toBoolean(2), true);
  assert.equal(toBoolean(null), false);
  assert.equal(toInteger(-5), 0);
  assert.equal(toInteger(3.9), 3);
  assert.equal(toInteger('8', { max: 5 }), 5);
  assert.equal(toInteger('abc', { fallback: 2 }), 2);
  assert.equal(toTimestamp('1700000000000'), 1700000000000);
  assert.equal(toTimestamp(-1), 0);
  assert.equal(toTimestamp('nope'), 0);
  assert.equal(toTimestamp(Infinity), 0);
});

test('normalizeSeries：完整字段、别名与默认值', () => {
  const series = normalizeSeries({
    seriesId: 123,
    title: ' 测试剧 ',
    coverUrl: 'https://example.com/c.jpg',
    summary: '简介',
    totalEpisodes: '80',
    sourceIds: ['a', 'b', 'a', 3, ''],
    updatedAt: 1700000000000,
    unknownField: 'ignored',
  });
  assert.deepEqual(series, {
    seriesId: '123',
    title: '测试剧',
    coverUrl: 'https://example.com/c.jpg',
    summary: '简介',
    totalEpisodes: 80,
    sourceIds: ['a', 'b', '3'],
    updatedAt: 1700000000000,
  });
  assert.equal('unknownField' in series, false);
  assert.deepEqual(normalizeSeries({ series_id: 9, total_episodes: -4 }), {
    seriesId: '9',
    title: '',
    coverUrl: '',
    summary: '',
    totalEpisodes: 0,
    sourceIds: [],
    updatedAt: 0,
  });
  assert.deepEqual(normalizeSeries(null), normalizeSeries({}));
  assert.deepEqual(normalizeSeries('not-object'), normalizeSeries({}));
});

test('normalizeSeries / normalizeEpisode 不修改入参（冻结输入安全）', () => {
  const rawSeries = deepFreeze({ seriesId: 1, sourceIds: ['x'], totalEpisodes: 2 });
  const rawEpisode = deepFreeze({ seriesId: 1, vid: 5, vid_index: 7, duration: 12 });
  assert.equal(normalizeSeries(rawSeries).seriesId, '1');
  assert.deepEqual(normalizeSeries(rawSeries).sourceIds, ['x']);
  const episode = normalizeEpisode(rawEpisode);
  assert.equal(episode.vid, '5');
  assert.equal(episode.vidIndex, 7);
  assert.equal(episode.durationSec, 12);
  assert.equal(rawEpisode.vid, 5);
});

test('normalizeEpisode：字符串 vid、access 默认 unknown、数值裁剪', () => {
  const episode = normalizeEpisode({ seriesId: 1, vid: 0, vidIndex: -3, title: 'T', durationSec: 'x', sourceId: 4 });
  assert.deepEqual(episode, {
    seriesId: '1',
    vid: '0',
    vidIndex: 0,
    title: 'T',
    durationSec: 0,
    access: 'unknown',
    sourceId: '4',
  });
  assert.equal(normalizeEpisode({ access: 'VIP' }).access, 'vip');
  assert.equal(normalizeEpisode({ durationSec: -9 }).durationSec, 0);
});

test('normalizeSourceDescriptor：布尔化、能力包与优先级', () => {
  const descriptor = normalizeSourceDescriptor({
    id: 7,
    kind: 'Official-Web',
    enabled: 'true',
    capabilities: { hls: true, download: 0, h265: 'yes' },
    priority: '3.5',
    extra: 1,
  });
  assert.deepEqual(descriptor, {
    id: '7',
    kind: 'official-web',
    enabled: true,
    capabilities: { hls: true, download: false, h265: true },
    priority: 3.5,
  });
  assert.deepEqual(normalizeSourceDescriptor({ capabilities: ['hls', 'mp4'] }).capabilities, { hls: true, mp4: true });
  assert.equal(normalizeSourceDescriptor({}).enabled, false);
  assert.equal(normalizeSourceDescriptor({}).kind, 'unknown');
  assert.deepEqual(normalizeSourceDescriptor({ capabilities: null }).capabilities, {});
});

test('normalizeLibraryItem：布尔字段与墓碑', () => {
  const item = normalizeLibraryItem({
    seriesId: 55,
    title: '剧',
    coverUrl: 'c',
    favorite: 1,
    followed: 'false',
    managed: 0,
    tombstone: true,
    updatedAt: '1234',
    junk: true,
  });
  assert.deepEqual(item, {
    seriesId: '55',
    title: '剧',
    coverUrl: 'c',
    favorite: true,
    followed: false,
    managed: false,
    tombstone: true,
    updatedAt: 1234,
  });
  assert.deepEqual(normalizeLibraryItem(), {
    seriesId: '',
    title: '',
    coverUrl: '',
    favorite: false,
    followed: false,
    managed: false,
    tombstone: false,
    updatedAt: 0,
  });
});

test('normalizePlaybackProgress：intent 约束与代际', () => {
  assert.equal(normalizeProgressIntent('SEEK'), 'seek');
  assert.equal(normalizeProgressIntent('bogus'), DEFAULT_PROGRESS_INTENT);
  assert.equal(normalizeProgressIntent(undefined), 'sample');
  const progress = normalizePlaybackProgress({
    seriesId: 1,
    vid: 2,
    vidIndex: '3',
    positionSec: '12.5',
    durationSec: 100,
    completed: 'false',
    intent: 'reset',
    resetGeneration: -2,
    updatedAt: 500,
    updatedBy: 88,
  });
  assert.deepEqual(progress, {
    seriesId: '1',
    vid: '2',
    vidIndex: 3,
    positionSec: 12.5,
    durationSec: 100,
    completed: false,
    intent: 'reset',
    resetGeneration: 0,
    updatedAt: 500,
    updatedBy: '88',
  });
  assert.equal(normalizePlaybackProgress({ intent: 'explicit' }).intent, 'explicit');
  assert.equal(normalizePlaybackProgress({ positionSec: -4 }).positionSec, 0);
});

test('normalizeWatchHistoryEntry：进度继承剧/集并区分来源', () => {
  const entry = normalizeWatchHistoryEntry({
    series_id: 10,
    last_vid: 20,
    last_vid_index: 5,
    last_played_at: 999,
    progress: { positionSec: 30, completed: true },
  });
  assert.equal(entry.seriesId, '10');
  assert.equal(entry.lastVid, '20');
  assert.equal(entry.lastVidIndex, 5);
  assert.equal(entry.lastPlayedAt, 999);
  assert.equal(entry.source, 'local');
  assert.equal(entry.progress.seriesId, '10');
  assert.equal(entry.progress.vid, '20');
  assert.equal(entry.progress.vidIndex, 5);
  assert.equal(entry.progress.completed, true);
  assert.equal(entry.progress.positionSec, 30);
  const official = normalizeWatchHistoryEntry({ seriesId: 'a', progress: { seriesId: 'b', vid: 'v' }, source: 'OFFICIAL' });
  assert.equal(official.progress.seriesId, 'b');
  assert.equal(official.progress.vid, 'v');
  assert.equal(official.source, 'official');
  assert.deepEqual(normalizeWatchHistoryEntry({}).progress.intent, 'sample');
});

test('normalizeDownloadStatus：已知状态保留、别名映射、未知回退 pending', () => {
  assert.equal(normalizeDownloadStatus('downloading'), DOWNLOAD_STATUSES.DOWNLOADING);
  assert.equal(normalizeDownloadStatus('STOPPED'), DOWNLOAD_STATUSES.PAUSED);
  assert.equal(normalizeDownloadStatus('queued'), DOWNLOAD_STATUSES.PENDING);
  assert.equal(normalizeDownloadStatus('done'), DOWNLOAD_STATUSES.COMPLETED);
  assert.equal(normalizeDownloadStatus('weird'), DOWNLOAD_STATUSES.PENDING);
  assert.equal(normalizeDownloadStatus(undefined), DOWNLOAD_STATUSES.PENDING);
});

test('normalizeDownloadTask：规范字段、进度裁剪、字节对象与墓碑', () => {
  const task = normalizeDownloadTask({
    id: 77,
    seriesId: 1,
    episodeVid: 2,
    vidIndex: '3',
    title: '第 3 集',
    quality: '720P',
    status: 'stopped',
    progress: 130,
    bytes: { received: 50, total: 40 },
    errorCode: 'NETWORK_ERROR',
    destination: '/tmp/a.mp4',
    attempts: 2,
    createdAt: 100,
    updatedAt: 200,
    tombstone: 0,
    extra: 'ignored',
  });
  assert.deepEqual(task, {
    id: '77',
    seriesId: '1',
    episodeVid: '2',
    vidIndex: 3,
    title: '第 3 集',
    quality: '720p',
    status: 'paused',
    progress: 100,
    bytes: { received: 40, total: 40 },
    errorCode: 'NETWORK_ERROR',
    destination: '/tmp/a.mp4',
    attempts: 2,
    createdAt: 100,
    updatedAt: 200,
    tombstone: false,
  });
  const fromTopLevel = normalizeDownloadTask({ id: 't', receivedBytes: 10, totalBytes: 100, quality: 'bogus' });
  assert.deepEqual(fromTopLevel.bytes, { received: 10, total: 100 });
  assert.equal(fromTopLevel.quality, 'auto');
  assert.equal(fromTopLevel.status, 'pending');
  assert.equal(fromTopLevel.progress, 0);
  const fromNumber = normalizeDownloadTask({ id: 'n', bytes: 800, receivedBytes: 200 });
  assert.deepEqual(fromNumber.bytes, { received: 200, total: 800 });
  const receivedOnly = normalizeDownloadTask({ bytes: { received: 30 } });
  assert.deepEqual(receivedOnly.bytes, { received: 30, total: 30 });
  assert.equal(normalizeDownloadTask({ progress: -5 }).progress, 0);
});

test('normalizeUserSettings 委托设置迁移并得到完整默认值', () => {
  assert.deepEqual(normalizeUserSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeUserSettings({ theme: 'dark', playback: { autoNext: false } }), {
    ...DEFAULT_SETTINGS,
    theme: 'dark',
    playback: { ...DEFAULT_SETTINGS.playback, autoNext: false },
  });
});

test('normalizeDeviceInfo：默认平台 unknown 与字符串化 buildNumber', () => {
  const info = normalizeDeviceInfo({
    deviceId: 123,
    platform: 'Win32',
    osVersion: '10.0.26200',
    appVersion: '6.56.0',
    buildNumber: 5,
    lastSeenAt: '1700000000000',
    name: ' 我的电脑 ',
    extra: true,
  });
  assert.deepEqual(info, {
    deviceId: '123',
    platform: 'win32',
    osVersion: '10.0.26200',
    appVersion: '6.56.0',
    buildNumber: '5',
    lastSeenAt: 1700000000000,
    name: '我的电脑',
  });
  assert.deepEqual(normalizeDeviceInfo(null), {
    deviceId: '',
    platform: 'unknown',
    osVersion: '',
    appVersion: '',
    buildNumber: '',
    lastSeenAt: 0,
    name: '',
  });
});
