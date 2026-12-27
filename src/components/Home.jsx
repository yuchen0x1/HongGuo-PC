import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Film, Play, RefreshCw, Search } from './icons';
import { readLocalLibrary, subscribeLocalLibrary } from '../localLibrary';
import { feedCacheKey, readFeedCache, writeFeedCache } from './feedCache.mjs';
import { playRecommendedDrama, waitForRequest } from './randomDramaModel.mjs';
import { PageHeader, SectionHeader, PosterCard, Badge, Button, EmptyState, Skeleton, ProgressBar, Chip } from '../ui/index.js';
import './Home.css';

const HOME_FEED_KEY = feedCacheKey('home', 'hongguo', 'hot-drama', 'app');

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function taskProgress(task) {
  const explicit = Number(task?.progress);
  if (Number.isFinite(explicit)) return Math.max(0, Math.min(100, explicit));
  const received = Number(task?.receivedBytes);
  const total = Number(task?.totalBytes);
  return received >= 0 && total > 0 ? Math.max(0, Math.min(100, (received / total) * 100)) : 0;
}

export default function Home({ active = true, onNavigate }) {
  const [history, setHistory] = useState({ items: [], loading: true, error: '' });
  const [downloads, setDownloads] = useState({ tasks: [], status: null, loading: true, error: '' });
  const [hot, setHot] = useState({ items: [], savedAt: 0, loading: true, error: '' });
  const [library, setLibrary] = useState({ items: [], error: '' });
  const [opening, setOpening] = useState('');
  const [playError, setPlayError] = useState('');
  const hotRequest = useRef(0);
  const openRequest = useRef(0);
  const openAbortRef = useRef(null);
  const historyRequest = useRef(0);
  const downloadsRequest = useRef(0);
  const mountedRef = useRef(true);
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      openRequest.current++;
      openAbortRef.current?.abort();
      openAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (active) return;
    openRequest.current++;
    openAbortRef.current?.abort();
    openAbortRef.current = null;
    setOpening('');
    setPlayError('');
  }, [active]);

  const loadHistory = useCallback(async () => {
    const request = ++historyRequest.current;
    const api = window.electronAPI;
    if (!api?.getWatchHistory) {
      if (activeRef.current) setHistory({ items: [], loading: false, error: '' });
      return;
    }
    setHistory(current => ({ ...current, loading: current.items.length === 0, error: '' }));
    try {
      const result = await api.getWatchHistory();
      if (request !== historyRequest.current || !activeRef.current) return;
      if (!result?.success) throw new Error(result?.error || '观看记录暂时不可用');
      const rows = Array.isArray(result.results) ? result.results : [];
      setHistory({ items: rows, loading: false, error: '' });
    } catch (error) {
      if (request !== historyRequest.current || !activeRef.current) return;
      setHistory(current => ({ ...current, loading: false, error: error.message || '观看记录加载失败' }));
    }
  }, []);

  const loadDownloads = useCallback(async () => {
    const request = ++downloadsRequest.current;
    const api = window.electronAPI;
    if (!api?.getDownloadTasks) {
      if (activeRef.current) setDownloads({ tasks: [], status: null, loading: false, error: '' });
      return;
    }
    setDownloads(current => ({ ...current, loading: current.tasks.length === 0, error: '' }));
    try {
      const [tasks, status] = await Promise.all([
        api.getDownloadTasks(),
        api.getQueueStatus ? api.getQueueStatus().catch(() => null) : Promise.resolve(null),
      ]);
      if (request !== downloadsRequest.current || !activeRef.current) return;
      setDownloads({
        tasks: Array.isArray(tasks) ? tasks : [],
        status: status || null,
        loading: false,
        error: '',
      });
    } catch (error) {
      if (request !== downloadsRequest.current || !activeRef.current) return;
      setDownloads(current => ({ ...current, loading: false, error: error.message || '下载任务加载失败' }));
    }
  }, []);

  const loadHot = useCallback(async (forceRefresh = false) => {
    const request = ++hotRequest.current;
    const cached = readFeedCache(HOME_FEED_KEY);
    if (cached?.items?.length && !forceRefresh) {
      setHot({ items: cached.items, savedAt: cached.savedAt || 0, loading: false, error: '' });
    } else {
      setHot(current => ({ ...current, loading: current.items.length === 0, error: '' }));
    }
    const api = window.electronAPI;
    if (!api?.browseList) {
      setHot(current => ({ ...current, loading: false }));
      return;
    }
    try {
      const result = await waitForRequest(api.browseList({
        source: 'hongguo', category: 'hot-drama', page: 1, catalogChannel: 'app', forceRefresh,
      }), { message: '热播榜加载超时，请重试' });
      if (request !== hotRequest.current || !activeRef.current) return;
      if (!result?.success) throw new Error(result?.error || '热播榜暂时不可用');
      const items = (Array.isArray(result.results) ? result.results : []).filter(item =>
        item && /^\d{6,30}$/.test(String(item.series_id || '')) && item.series_title).slice(0, 12);
      if (!items.length) throw new Error('热播榜这次没有返回内容');
      const savedAt = Date.now();
      writeFeedCache(HOME_FEED_KEY, items, savedAt);
      setHot({ items, savedAt, loading: false, error: '' });
    } catch (error) {
      if (request !== hotRequest.current || !activeRef.current) return;
      setHot(current => ({
        ...current,
        loading: false,
        error: error.message || '热播榜加载失败',
      }));
    }
  }, []);

  const loadLibrary = useCallback(() => {
    try { setLibrary(readLocalLibrary()); }
    catch (error) { setLibrary({ items: [], error: error.message || '本机收藏读取失败' }); }
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    loadHistory();
    loadDownloads();
    loadHot();
    loadLibrary();
    return () => {
      historyRequest.current++;
      downloadsRequest.current++;
      hotRequest.current++;
    };
  }, [active, loadDownloads, loadHistory, loadHot, loadLibrary]);

  useEffect(() => {
    if (!active) return undefined;
    const api = window.electronAPI;
    const cleanups = [
      api?.onWatchHistoryUpdated?.(() => loadHistory()),
      api?.onDownloadTaskAdded?.(() => loadDownloads()),
      api?.onDownloadCompleted?.(() => loadDownloads()),
      api?.onDownloadFailed?.(() => loadDownloads()),
      api?.onDownloadStopped?.(() => loadDownloads()),
      api?.onDownloadQueueChanged?.(() => loadDownloads()),
      api?.onDownloadProgress?.(patch => {
        if (!patch?.id) return;
        setDownloads(current => {
          if (!current.tasks.some(task => task.id === patch.id)) return current;
          return { ...current, tasks: current.tasks.map(task => task.id === patch.id
            ? { ...task, ...patch, status: 'downloading' } : task) };
        });
      }),
    ].filter(value => typeof value === 'function');
    let unsubscribeLibrary = () => {};
    try {
      if (typeof window.addEventListener === 'function') unsubscribeLibrary = subscribeLocalLibrary(setLibrary);
    } catch { /* 本机收藏不可用时保留空态 */ }
    return () => {
      cleanups.forEach(cleanup => cleanup());
      unsubscribeLibrary();
    };
  }, [active, loadDownloads, loadHistory]);

  const continueRows = useMemo(() =>
    history.items.filter(row => row && row.completed !== true).slice(0, 4), [history.items]);
  const updateRows = useMemo(() =>
    history.items.filter(row => row && (row.hasUpdates || Number(row.unreadEpisodes) > 0)), [history.items]);
  const activeTasks = useMemo(() =>
    (downloads.tasks || []).filter(task => ['downloading', 'pending', 'failed'].includes(task?.status)).slice(0, 3),
  [downloads.tasks]);
  const favoriteItems = useMemo(() => {
    const favorites = (library.items || []).filter(item => item?.favorite);
    return { count: favorites.length, recent: favorites.slice(0, 3) };
  }, [library.items]);

  const openHistory = async (row) => {
    if (!activeRef.current || !row || opening) return;
    const request = ++openRequest.current;
    setOpening(String(row.series_id));
    setPlayError('');
    try {
      const result = await waitForRequest(window.electronAPI.playSeries({
        seriesId: row.series_id, vidIndex: row.vid_index, resume: true,
      }), { message: '打开播放器超时，请重试' });
      if (request !== openRequest.current || !mountedRef.current) return;
      if (!result?.success) throw new Error(result?.error || '打开播放器失败，请重试');
      try {
        if (window.electronAPI.acknowledgeWatchUpdates) {
          await window.electronAPI.acknowledgeWatchUpdates(row.series_id, {
            total: row.total, sequelIds: (row.sequels || []).map(item => item.series_id),
          });
        }
      } catch { /* 播放已打开，更新标记可稍后重试 */ }
      if (request === openRequest.current && mountedRef.current && activeRef.current) onNavigate?.('player');
    } catch (error) {
      if (request === openRequest.current && mountedRef.current && activeRef.current) setPlayError(error.message || '打开播放器失败，请重试');
    } finally {
      if (request === openRequest.current && mountedRef.current && activeRef.current) setOpening('');
    }
  };

  const openHot = async (item) => {
    if (!activeRef.current || !item || opening || openAbortRef.current) return;
    const controller = new AbortController();
    openAbortRef.current = controller;
    const request = ++openRequest.current;
    setOpening(String(item.series_id));
    setPlayError('');
    try {
      await playRecommendedDrama(window.electronAPI, item, { signal: controller.signal });
      if (request === openRequest.current && mountedRef.current && activeRef.current) onNavigate?.('player');
    } catch (error) {
      if (request === openRequest.current && mountedRef.current && activeRef.current) setPlayError(error.message || '打开剧集失败，请重试');
    } finally {
      if (openAbortRef.current === controller) openAbortRef.current = null;
      if (request === openRequest.current && mountedRef.current && activeRef.current) setOpening('');
    }
  };

  return <section className="home-container" aria-labelledby="home-title">
    <p className="home-eyebrow">RED CINEMA</p>
    <PageHeader
      className="home-header"
      titleId="home-title"
      title="接着看，也发现下一部"
      description="继续上次的进度，查看下载，再从热播榜挑一部新故事。"
      actions={<div className="home-header-actions">
        <Button variant="primary" icon={<Search size={15} />} onClick={() => onNavigate?.('download')}>搜索与下载</Button>
        <Button icon={<Film size={15} />} onClick={() => onNavigate?.('browse')}>发现短剧</Button>
      </div>}
    />

    {playError && <div className="alert alert-error home-play-error" role="alert">{playError}</div>}

    <div className="home-primary-grid">
      <section className="home-panel home-continue" aria-labelledby="home-continue-title">
        <SectionHeader className="home-panel-head" titleId="home-continue-title" title="继续观看" description="从上次停下的位置接着看。"
          action={<Button variant="ghost" size="sm" className="home-text-action" onClick={() => onNavigate?.('history')}>全部记录</Button>} />
        {history.loading && !continueRows.length ? <div role="status"><div className="home-loading"><RefreshCw size={18} className="spin" />正在读取观看记录…</div><div className="home-continue-list"><Skeleton variant="block" /><Skeleton variant="block" /></div></div>
          : history.error && !continueRows.length ? <div className="home-inline-state" role="alert"><span>{history.error}</span><Button size="sm" onClick={loadHistory}>重试</Button></div>
            : continueRows.length ? <div className="home-continue-list">
              {continueRows.map(row => {
                const percent = Math.min(100, Math.max(0, ((Math.max(1, row.vid_index) - 1) / Math.max(1, row.total || 1)) * 100));
                return <div className="home-continue-item" key={row.series_id}>
                  <button type="button" className="home-continue-card"
                    disabled={!!opening} aria-busy={opening === String(row.series_id) ? 'true' : undefined} onClick={() => openHistory(row)}>
                    <span className="home-cover">{row.cover ? <img src={row.cover} alt="" loading="lazy" /> : <Film size={24} />}</span>
                    <span className="home-continue-copy">
                      <strong>{row.series_title}</strong>
                      <small>看到第 {row.vid_index || 1} 集 / 共 {row.total || '?'} 集 · {formatDuration(row.currentTime)}</small>
                      <span className="home-continue-cta"><Play size={13} />{opening === String(row.series_id) ? '正在打开…' : '继续观看'}</span>
                    </span>
                  </button>
                  <ProgressBar className="home-continue-progress" value={percent} label={`${row.series_title}观看进度`} />
                  <Button variant="ghost" size="sm" className="home-continue-detail" onClick={() => onNavigate?.('detail', { seriesId: row.series_id })}>剧集详情</Button>
                </div>;
              })}
            </div> : <EmptyState className="home-empty" title="还没有观看记录" action={<Button size="sm" onClick={() => onNavigate?.('browse')}>去发现短剧</Button>} />}
        {history.error && continueRows.length > 0 && <p className="home-inline-note">记录刷新失败，仍显示上次读取的内容。</p>}
      </section>

      <div className="home-side-stack">
        <section className="home-panel home-download-card" aria-labelledby="home-download-title">
          <SectionHeader className="home-panel-head" titleId="home-download-title" title="下载任务"
            description={downloads.status?.downloading ? `正在下载 ${downloads.status.downloading} 项` : '队列空闲'}
            action={<Button variant="ghost" size="sm" className="home-text-action" onClick={() => onNavigate?.('manager')}>下载管理</Button>} />
          {downloads.loading && !activeTasks.length ? <div role="status"><div className="home-loading"><RefreshCw size={18} className="spin" />正在读取队列…</div><Skeleton variant="block" /></div>
            : downloads.error && !activeTasks.length ? <div className="home-inline-state" role="alert"><span>{downloads.error}</span><Button size="sm" onClick={loadDownloads}>重试</Button></div>
              : activeTasks.length ? <div className="home-task-list">
                {activeTasks.map(task => {
                  const percent = taskProgress(task);
                  const failed = task.status === 'failed';
                  return <div className="home-task-item" key={task.id}>
                    <button type="button" className={`home-task ${failed ? 'is-failed' : ''}`} onClick={() => onNavigate?.('manager')}>
                      <span className="home-task-icon"><Download size={16} /></span>
                      <span className="home-task-copy">
                        <strong>{task.title || task.filename || '下载任务'}</strong>
                        <small>{failed ? (task.error || '下载失败') : task.status === 'pending' ? '等待开始' : `${Math.round(percent)}% · ${formatBytes(task.receivedBytes)}`}</small>
                      </span>
                    </button>
                    <ProgressBar className="home-task-progress" value={percent} label={`${task.title || task.filename || '下载任务'}下载进度`} />
                  </div>;
                })}
              </div> : <EmptyState className="home-empty compact" title="暂无下载任务" action={<Button size="sm" onClick={() => onNavigate?.('download')}>搜索并下载</Button>} />}
        </section>

        <section className="home-panel home-update-card" aria-labelledby="home-update-title">
          <SectionHeader className="home-panel-head" titleId="home-update-title" title="收藏与更新" description="本机收藏与待追提醒"
            action={<Button variant="ghost" size="sm" className="home-text-action" onClick={() => onNavigate?.('calendar')}>查看全部</Button>} />
          <div className="home-mini-stats">
            <button type="button" onClick={() => onNavigate?.('calendar')}><b>{favoriteItems.count}</b><span>本机收藏</span></button>
            <button type="button" onClick={() => onNavigate?.('history')}><b>{updateRows.length}</b><span>有更新</span></button>
          </div>
          {updateRows.length > 0 ? <div className="home-update-list">
            {updateRows.slice(0, 3).map(row => <button type="button" key={row.series_id} onClick={() => onNavigate?.('history')}>
              <span className="home-update-title">{row.series_title}</span><Badge tone="accent">{row.unreadEpisodes > 0 ? `新增 ${row.unreadEpisodes} 集` : '有待查看更新'}</Badge>
            </button>)}
          </div> : favoriteItems.recent.length > 0 ? <div className="home-update-list">
            {favoriteItems.recent.map(item => <button type="button" key={item.id} onClick={() => onNavigate?.('calendar')}>
              <span className="home-update-title">{item.title}</span><Chip className="home-update-chip">本机收藏</Chip>
            </button>)}
          </div> : library.error ? <p className="home-inline-note">{library.error}</p>
            : <EmptyState className="home-library-empty" title="还没有本机收藏" description="收藏一部短剧后，这里会显示更新线索。" />}
        </section>
      </div>
    </div>

    <section className="home-hot" aria-labelledby="home-hot-title">
      <SectionHeader className="home-panel-head" titleId="home-hot-title" title="热播精选" description="红果 App 热播榜，挑选下一部值得开始的故事。"
        action={<div className="home-hot-actions">
          <Button size="sm" loading={hot.loading} icon={<RefreshCw size={14} />} onClick={() => loadHot(true)}>刷新</Button>
          <Button variant="ghost" size="sm" className="home-text-action" onClick={() => onNavigate?.('browse')}>浏览全部</Button>
        </div>} />
      {hot.loading && !hot.items.length ? <div role="status" aria-label="正在加载热播榜"><div className="home-hot-grid" aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => <div className="home-hot-skeleton" key={index}><Skeleton variant="poster" /><Skeleton variant="text" width="82%" /><Skeleton variant="text" width="54%" height={8} /></div>)}
      </div></div> : hot.items.length ? <div className="home-hot-grid">
        {hot.items.slice(0, 6).map((item, index) => <article className="home-hot-item" key={item.series_id}>
          <div className="home-hot-media">
            <PosterCard className="home-hot-poster" title={item.series_title} cover={item.cover}
              meta={[item.episode_count > 0 && `${item.episode_count} 集`, item.heat].filter(Boolean).join(' · ') || '热播推荐'}
              badge={<Badge tone="accent">第 {item.rank || index + 1} 名</Badge>} loading={opening === String(item.series_id)} />
            <button type="button" className="home-hot-card" disabled={!!opening} aria-busy={opening === String(item.series_id) ? 'true' : undefined}
              aria-label={`播放《${item.series_title}》`} onClick={() => openHot(item)}>
              <span className="home-hot-play"><Play size={16} />{opening === String(item.series_id) ? '正在打开…' : '播放'}</span>
            </button>
          </div>
          <Button variant="ghost" size="sm" className="home-hot-detail" onClick={() => onNavigate?.('detail', { seriesId: item.series_id })}>剧集详情</Button>
        </article>)}
      </div> : <div className="home-inline-state" role="alert">
        <span>{hot.error || '热播榜暂时没有内容'}</span>
        <Button size="sm" onClick={() => loadHot(true)}>重试</Button>
      </div>}
      {hot.error && hot.items.length > 0 && <p className="home-inline-note">刷新失败，仍显示上次加载的热播榜单。</p>}
    </section>
  </section>;
}
