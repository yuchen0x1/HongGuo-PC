import { test } from 'node:test';
import assert from 'node:assert/strict';
import { episodeStatusLabel, normalizeEpisodes, buildSeriesView } from '../seriesDetailModel.mjs';

const detail = {
  series_id: '7000001',
  series_title: '测试短剧',
  cover: 'https://example.invalid/cover.jpg',
  total: 3,
  completedCount: 1,
  episodes: [
    { vid: 'v3', vid_index: 3, title: '第三集', status: 'missing', progress: 0 },
    { vid: 'v1', vid_index: 1, title: '', status: 'completed', progress: 100 },
    { vid: 'v2', vid_index: 2, title: '第二集', status: 'downloading', progress: 37.6 },
    { vid: 'bad', vid_index: 'x', status: 'missing' },
  ],
};

test('episodeStatusLabel maps real states and clamps download progress', () => {
  assert.equal(episodeStatusLabel({ status: 'completed' }), '已下载');
  assert.equal(episodeStatusLabel({ status: 'downloading', progress: 37.6 }), '下载中 38%');
  assert.equal(episodeStatusLabel({ status: 'downloading', progress: 140 }), '下载中 100%');
  assert.equal(episodeStatusLabel({ status: 'downloading' }), '下载中');
  assert.equal(episodeStatusLabel({ status: 'pending' }), '等待下载');
  assert.equal(episodeStatusLabel({ status: 'failed' }), '下载失败');
  assert.equal(episodeStatusLabel({ status: 'unknown' }), '未下载');
  assert.equal(episodeStatusLabel(null), '未下载');
});

test('normalizeEpisodes sorts by index, drops invalid rows and derives labels', () => {
  const episodes = normalizeEpisodes(detail);
  assert.deepEqual(episodes.map(episode => episode.index), [1, 2, 3]);
  assert.equal(episodes[0].label, '第 1 集');
  assert.equal(episodes[0].title, '');
  assert.equal(episodes[1].statusLabel, '下载中 38%');
  assert.deepEqual(normalizeEpisodes(null), []);
});

test('buildSeriesView derives badges, stats and description from real payloads', () => {
  const view = buildSeriesView(detail, {
    description: '真实简介文本',
    cover: 'https://example.invalid/public-cover.jpg',
    rating: 8.6,
    favorite_count: 12,
    like_count: 0,
    completion_status: 'ongoing',
    episode_label: '更新至 3 集',
    published_at: Date.UTC(2026, 11, 1),
  });
  assert.equal(view.title, '测试短剧');
  assert.equal(view.cover, 'https://example.invalid/cover.jpg');
  assert.equal(view.total, 3);
  assert.equal(view.completed, 1);
  assert.equal(view.metaLine, '共 3 集 · 已下载 1 集');
  assert.equal(view.description, '真实简介文本');
  assert.deepEqual(view.badges, [
    { tone: 'accent', text: '连载中' },
    { tone: 'neutral', text: '共 3 集' },
    { tone: 'accent', text: '已下载 1 集' },
  ]);
  assert.deepEqual(view.stats.map(item => item.label), ['评分', '收藏', '点赞', '上线']);
  assert.equal(view.stats[0].value, '8.6');
});

test('buildSeriesView stays honest when public metadata is missing', () => {
  const view = buildSeriesView({ series_title: '未命名短剧', total: 0, episodes: [] }, null);
  assert.equal(view.title, '未命名短剧');
  assert.equal(view.cover, '');
  assert.deepEqual(view.badges, []);
  assert.deepEqual(view.stats, []);
  assert.equal(view.description, '');
  assert.equal(view.metaLine, '');
  assert.deepEqual(view.episodes, []);
});

test('buildSeriesView only accepts http(s) covers and uses public cover as fallback', () => {
  const view = buildSeriesView({ series_title: 'A', total: 1, cover: 'file:///C:/secret.jpg', episodes: [{ vid: 'v', vid_index: 1, status: 'missing' }] }, { cover: 'https://example.invalid/remote.jpg' });
  assert.equal(view.cover, 'https://example.invalid/remote.jpg');
  const rejected = buildSeriesView({ series_title: 'A', cover: 'javascript:alert(1)', episodes: [] }, { cover: 'data:image/png;base64,xx' });
  assert.equal(rejected.cover, '');
  assert.equal(rejected.metaLine, '');
});
