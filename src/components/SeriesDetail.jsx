import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader, SectionHeader, PosterCard, Badge, Button, EmptyState, Skeleton } from '../ui/index.js';
import { buildSeriesView, buildResumeInfo } from './seriesDetailModel.mjs';
import { waitForRequest } from './randomDramaModel.mjs';
import './SeriesDetail.css';

// 独立剧集详情页：全部数据来自现有真实接口
//   getSeriesEpisodes（分集/下载状态/标题/封面）
//   getPublicDetails（简介/评分/完结状态/收藏点赞，失败时明确说明）
//   searchResolve（本地无档案时的官方目录兜底）
//   playSeries（播放/续播）
// 不内置任何写死的剧集、集数或简介。
export default function SeriesDetail({ seriesId = '', active = true, onNavigate, onBack, backLabel = '返回发现' }) {
  const id = String(seriesId || '');
  const requestRef = useRef(0);
  const playRequestRef = useRef(0);
  const scopeRef = useRef({ id, active });
  const loadingAbortRef = useRef(null);
  const playAbortRef = useRef(null);
  const playingRef = useRef(false);
  scopeRef.current = { id, active };
  const [loadedId, setLoadedId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState(null);
  const [publicInfo, setPublicInfo] = useState(null);
  const [publicError, setPublicError] = useState('');
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState('');
  const [resumeInfo, setResumeInfo] = useState(null);

  const load = useCallback(async () => {
    if (!id || !scopeRef.current.active || scopeRef.current.id !== id) return;
    loadingAbortRef.current?.abort();
    const controller = new AbortController();
    loadingAbortRef.current = controller;
    const request = ++requestRef.current;
    const current = () => request === requestRef.current && scopeRef.current.id === id && scopeRef.current.active;
    setLoadedId(id);
    setLoading(true);
    setError('');
    setActionError('');
    setDetail(null);
    setPublicInfo(null);
    setPublicError('');
    setResumeInfo(null);
    try {
      const api = window.electronAPI || {};
      if (typeof api.getSeriesEpisodes !== 'function') throw new Error('当前版本不支持读取剧集分集');
      let episodesResult = await api.getSeriesEpisodes(id);
      if (!current()) return;
      const data = episodesResult?.data;
      const needsResolve = !episodesResult?.success || !data || !Number(data.total)
        || !data.series_title || data.series_title === '未命名短剧';
      if (needsResolve && typeof api.searchResolve === 'function') {
        const resolved = await waitForRequest(api.searchResolve(id), { signal: controller.signal, message: '读取剧集目录超时，请重试' });
        if (!current()) return;
        if (resolved?.success) episodesResult = await api.getSeriesEpisodes(id);
        if (!current()) return;
      }
      if (!episodesResult?.success || !episodesResult.data) throw new Error(episodesResult?.error || '读取剧集分集失败');

      let info = null;
      let infoError = '';
      const historyRequest = typeof api.getWatchHistory === 'function'
        ? waitForRequest(api.getWatchHistory(), { signal: controller.signal, timeoutMs: 4000, message: '读取观看记录超时' }).catch(() => null)
        : Promise.resolve(null);
      if (typeof api.getPublicDetails === 'function') {
        try {
          const result = await waitForRequest(api.getPublicDetails(id), { signal: controller.signal, timeoutMs: 8000, message: '简介读取超时' });
          if (!current()) return;
          if (result && result.success !== false) info = result;
          else infoError = result?.error || '简介暂时无法读取';
        } catch (cause) {
          infoError = cause?.message || '简介暂时无法读取';
        }
      }
      const history = await historyRequest;
      if (!current()) return;
      setDetail(episodesResult.data);
      setPublicInfo(info);
      setPublicError(infoError);
      const saved = history?.success && Array.isArray(history.results)
        ? history.results.find(row => String(row?.series_id) === id) : null;
      setResumeInfo(buildResumeInfo(episodesResult.data, saved));
      setLoading(false);
    } catch (cause) {
      if (!current()) return;
      setDetail(null);
      setError(cause?.message || '读取剧集详情失败');
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setBusy('');
    setActionError('');
    if (active) load();
    return () => {
      requestRef.current++;
      playRequestRef.current++;
      playingRef.current = false;
      loadingAbortRef.current?.abort();
      playAbortRef.current?.abort();
    };
  }, [load, active]);

  const back = () => {
    requestRef.current++;
    playRequestRef.current++;
    loadingAbortRef.current?.abort();
    playAbortRef.current?.abort();
    if (onBack) onBack();
    else onNavigate?.('browse');
  };
  const backButton = <Button variant="ghost" className="detail-back" onClick={back}>{backLabel}</Button>;

  // 仅当详情页处于激活状态时才发起播放，避免后台页签误触导航。
  const play = async (vidIndex) => {
    if (!id || busy || playingRef.current || loading || loadedId !== id || !scopeRef.current.active || scopeRef.current.id !== id) return;
    const playable = (detail?.episodes || []).filter(episode => !episode.locked);
    if (!playable.length || (vidIndex != null && !playable.some(episode => Number(episode.vid_index) === Number(vidIndex)))) return;
    const request = ++playRequestRef.current;
    const controller = new AbortController();
    playAbortRef.current = controller;
    playingRef.current = true;
    const current = () => request === playRequestRef.current && scopeRef.current.id === id && scopeRef.current.active;
    setBusy('play');
    setActionError('');
    try {
      const api = window.electronAPI || {};
      if (typeof api.playSeries !== 'function') throw new Error('当前版本不支持打开播放');
      const firstIndex = playable[0].vid_index;
      const payload = vidIndex == null
        ? resumeInfo ? { seriesId: id, resume: true } : { seriesId: id, vidIndex: firstIndex }
        : { seriesId: id, vidIndex };
      let result = await waitForRequest(api.playSeries(payload), { signal: controller.signal, message: '打开播放器超时，请重试' });
      if (!current()) return;
      if (!result?.success && result?.code === 'SERIES_NOT_FOUND' && typeof api.searchResolve === 'function') {
        const resolved = await waitForRequest(api.searchResolve(id), { signal: controller.signal, message: '读取剧集目录超时，请重试' });
        if (!current()) return;
        if (!resolved?.success) throw new Error(resolved?.error || '加载剧集失败，请重试');
        result = await waitForRequest(api.playSeries(payload), { signal: controller.signal, message: '打开播放器超时，请重试' });
        if (!current()) return;
      }
      if (!result?.success) throw new Error(result?.error || '打开播放失败，请重试');
      onNavigate?.('player');
    } catch (cause) {
      if (current()) setActionError(cause?.message || '打开播放失败，请重试');
    } finally {
      if (current()) {
        playingRef.current = false;
        setBusy('');
      }
    }
  };
  const currentDetail = loadedId === id ? detail : null;
  const currentError = loadedId === id ? error : '';

  if (!id) {
    return (
      <div className="detail-page detail-page--empty">
        <EmptyState
          title="还没有选择剧集"
          description="从首页的继续观看或发现页的剧集卡片进入详情，即可查看简介与全部选集。"
          action={<Button variant="primary" onClick={back}>去发现短剧</Button>}
        />
      </div>
    );
  }

  if (!currentDetail && !currentError) {
    return (
      <div className="detail-page" role="status" aria-label="正在加载剧集详情">
        <div className="detail-body">
          {backButton}
          <div className="detail-skeleton-head"><Skeleton variant="text" width={120} /><Skeleton variant="text" width={260} height={28} /></div>
          <div className="detail-overview">
            <Skeleton variant="poster" />
            <div className="detail-skeleton-lines"><Skeleton variant="text" width="40%" /><Skeleton variant="text" /><Skeleton variant="text" /><Skeleton variant="text" width="70%" /></div>
          </div>
          <Skeleton variant="block" />
        </div>
      </div>
    );
  }

  if (currentError && !currentDetail) {
    return (
      <div className="detail-page detail-page--empty">
        <EmptyState
          title="剧集详情加载失败"
          description={`${currentError}（剧集编号 ${id}）`}
          action={<><Button variant="primary" onClick={load}>重试</Button>{backButton}</>}
        />
      </div>
    );
  }

  if (!currentDetail) return null;
  const view = buildSeriesView(currentDetail, publicInfo);
  const hasEpisodes = view.episodes.length > 0;
  const hasPlayableEpisodes = view.episodes.some(episode => !episode.locked);

  return (
    <div className="detail-page">
      <div className="detail-hero" aria-hidden="true">
        {view.cover && <img src={view.cover} alt="" draggable="false" />}
      </div>
      <div className="detail-body">
        {backButton}
        <PageHeader
          title={view.title}
          description={view.metaLine || ''}
          actions={<Button variant="primary" onClick={() => play(null)} loading={busy === 'play'} disabled={!hasPlayableEpisodes || !active || loading}>{resumeInfo ? `继续观看 · 第 ${resumeInfo.index} 集` : '开始播放'}</Button>}
        />
        {actionError && <div className="detail-alert" role="alert"><span>{actionError}</span></div>}
        <div className="detail-overview">
          <PosterCard title={view.title} cover={view.cover} meta={view.metaLine} />
          <div className="detail-info">
            {view.badges.length > 0 && (
              <div className="detail-badges">
                {view.badges.map(badge => <Badge key={`${badge.tone}-${badge.text}`} tone={badge.tone}>{badge.text}</Badge>)}
              </div>
            )}
            <h2 className="detail-info__title">剧情简介</h2>
            {publicInfo
              ? <p className="detail-desc">{view.description || '该剧集暂未提供简介。'}</p>
              : publicError
                ? <p className="detail-desc detail-desc--muted">简介暂时无法读取：{publicError}</p>
                : <p className="detail-desc detail-desc--muted">该剧集暂未提供简介。</p>}
            {view.stats.length > 0 && (
              <dl className="detail-stats">
                {view.stats.map(item => (
                  <div className="detail-stat" key={item.label}>
                    <dt>{item.label}</dt><dd>{item.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </div>
        <section className="detail-episodes" aria-labelledby="detail-episodes-title">
          <div id="detail-episodes-title">
            <SectionHeader title="选集" count={view.total > 0 ? `共 ${view.total} 集` : ''} />
          </div>
          {hasEpisodes && !hasPlayableEpisodes && <p className="detail-desc detail-desc--muted">这些分集需在来源平台解锁。</p>}
          {hasEpisodes ? (
            <div className="detail-episode-grid">
              {view.episodes.map(episode => (
                <button
                  key={`${episode.index}-${episode.vid}`}
                  type="button"
                  className={`detail-episode${episode.status === 'completed' ? ' is-downloaded' : ''}`}
                  disabled={episode.locked || busy !== '' || !active || loading}
                  onClick={() => play(episode.index)}
                  aria-label={`${episode.label}${episode.title ? ` ${episode.title}` : ''}，${episode.statusLabel}`}
                >
                  <span className="detail-episode__num">{episode.label}</span>
                  {episode.title && <span className="detail-episode__title">{episode.title}</span>}
                  <span className="detail-episode__status">{episode.statusLabel}</span>
                </button>
              ))}
            </div>
          ) : (
            <EmptyState
              title="暂无可播放分集"
              description="接口没有返回该剧集的分集列表，可以重试或返回发现页。"
              action={<Button onClick={load}>重试</Button>}
            />
          )}
        </section>
        {loading && <p className="detail-refreshing" role="status">正在刷新剧集信息…</p>}
      </div>
    </div>
  );
}
