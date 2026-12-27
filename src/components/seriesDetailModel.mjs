// 独立剧集详情页的纯数据模型：把 getSeriesEpisodes / getPublicDetails 的真实返回
// 归一化为页面视图，不生成任何模拟剧集、集数或简介。

const STATUS_LABELS = {
  completed: '已下载',
  downloading: '下载中',
  pending: '等待下载',
  missing: '未下载',
  failed: '下载失败',
  paused: '已暂停',
};

export function episodeStatusLabel(episode) {
  if (episode?.locked) return '需在来源平台解锁';
  const status = String(episode?.status || '');
  if (status === 'downloading') {
    const progress = Number(episode?.progress);
    const percent = Number.isFinite(progress) ? Math.max(0, Math.min(100, Math.round(progress))) : null;
    return percent == null ? '下载中' : `下载中 ${percent}%`;
  }
  return STATUS_LABELS[status] || '未下载';
}

export function normalizeEpisodes(detail) {
  const list = Array.isArray(detail?.episodes) ? detail.episodes : [];
  return list
    .filter(episode => episode && Number.isFinite(Number(episode.vid_index)))
    .map(episode => {
      const index = Number(episode.vid_index);
      return {
        index,
        vid: typeof episode.vid === 'string' ? episode.vid : '',
        title: typeof episode.title === 'string' ? episode.title : '',
        label: `第 ${index} 集`,
        status: typeof episode.status === 'string' ? episode.status : 'missing',
        locked: !!episode.locked,
        statusLabel: episodeStatusLabel(episode),
      };
    })
    .sort((a, b) => a.index - b.index);
}

export function buildResumeInfo(detail, record) {
  if (!record || record.completed === true || String(record.series_id) !== String(detail?.series_id)) return null;
  const index = Number(record.vid_index);
  const currentTime = Number(record.currentTime);
  if (!Number.isSafeInteger(index) || index < 1 || !Number.isFinite(currentTime) || currentTime < 0) return null;
  const episodes = Array.isArray(detail?.episodes) ? detail.episodes : [];
  if (!episodes.some(episode => Number(episode?.vid_index) === index && !episode.locked)) return null;
  return { index, currentTime };
}

function httpCover(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim()) ? value.trim() : '';
}

function formatDate(timestamp) {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = part => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function buildSeriesView(detail, publicInfo) {
  const episodes = normalizeEpisodes(detail);
  const rawTotal = Number(detail?.total);
  const total = Number.isFinite(rawTotal) && rawTotal > episodes.length ? rawTotal : episodes.length;
  const rawCompleted = Number(detail?.completedCount);
  const completed = Number.isFinite(rawCompleted) ? rawCompleted : episodes.filter(episode => episode.status === 'completed').length;
  const title = (typeof detail?.series_title === 'string' && detail.series_title.trim()) || '未命名短剧';
  const cover = httpCover(detail?.cover) || httpCover(publicInfo?.cover);

  const badges = [];
  if (publicInfo?.completion_status === 'completed') badges.push({ tone: 'success', text: '已完结' });
  else if (publicInfo?.completion_status === 'ongoing') badges.push({ tone: 'accent', text: '连载中' });
  else if (typeof publicInfo?.episode_label === 'string' && publicInfo.episode_label.trim()) badges.push({ tone: 'neutral', text: publicInfo.episode_label.trim() });
  if (total > 0) badges.push({ tone: 'neutral', text: `共 ${total} 集` });
  if (completed > 0) badges.push({ tone: 'accent', text: `已下载 ${completed} 集` });

  const stats = [];
  const pushStat = (label, value, suffix = '') => {
    if (value === null || value === undefined || value === '') return;
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;
    stats.push({ label, value: `${numeric}${suffix}` });
  };
  pushStat('评分', publicInfo?.rating);
  pushStat('收藏', publicInfo?.favorite_count);
  pushStat('点赞', publicInfo?.like_count);
  const published = formatDate(publicInfo?.published_at);
  if (published) stats.push({ label: '上线', value: published });

  const metaLine = [total > 0 ? `共 ${total} 集` : '', completed > 0 ? `已下载 ${completed} 集` : ''].filter(Boolean).join(' · ');

  return {
    title,
    cover,
    total,
    completed,
    metaLine,
    badges,
    stats,
    episodes,
    description: typeof publicInfo?.description === 'string' ? publicInfo.description.trim() : '',
  };
}
