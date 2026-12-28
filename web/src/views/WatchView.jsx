import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computeResumePosition, pickNextEpisode } from '../../../src/core/playback.mjs';
import { SUPPORTED_QUALITIES } from '../../../src/core/settings.mjs';
import { selectPlaybackSource } from '../services.mjs';
import { detectBrowserCapabilities } from '../platform/web/capabilities.mjs';
import { useStore } from '../hooks/use-store.mjs';
import { useResource } from '../hooks/use-resource.mjs';
import { navigate, seriesHref, watchHref } from '../router.mjs';
import { episodeLabel, formatTime } from '../format.mjs';
import Icon from '../components/Icon.jsx';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews.jsx';

const HISTORY_SAVE_INTERVAL_MS = 5000;

function unsupportedText(reason) {
  if (reason === 'HLS_UNSUPPORTED') {
    return '当前浏览器不支持原生 HLS 播放（本版本未内置 MSE/HLS 播放器），请使用 Safari 或桌面版。';
  }
  if (reason === 'SOURCE_UNSUPPORTED') {
    return '服务端返回的播放源格式暂不支持在浏览器中直接播放，请更换清晰度或使用桌面版。';
  }
  return '服务端未返回可用的播放源，请稍后重试或更换清晰度。';
}

export default function WatchView({ app, route }) {
  const seriesId = (route.params.seriesId || '').trim();
  const vid = (route.params.vid || '').trim();
  const queryQuality = typeof route.query.quality === 'string' ? route.query.quality.trim() : '';
  const autoplayRequested = route.query.autoplay === '1';

  const settings = useStore(app.settings);
  const defaultQuality = settings?.playback?.defaultQuality || 'auto';
  const autoNextEnabled = settings?.playback?.autoNext !== false;
  const quality = queryQuality || defaultQuality;

  const detailRes = useResource(({ signal }) => app.services.series(seriesId, { signal }), [seriesId]);
  const playRes = useResource(({ signal }) => app.services.play(seriesId, vid, quality, { signal }), [seriesId, vid, quality]);

  const videoRef = useRef(null);
  const pendingResumeRef = useRef(null);
  const historyRecordedRef = useRef(false);

  const [notice, setNotice] = useState('');
  const [mediaError, setMediaError] = useState('');
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [ended, setEnded] = useState(false);

  const capabilities = useMemo(() => detectBrowserCapabilities(), []);

  const series = detailRes.status === 'ok' && detailRes.data ? detailRes.data.series : null;
  const episodes = useMemo(() => (detailRes.status === 'ok' && detailRes.data ? detailRes.data.episodes : []), [detailRes.status, detailRes.data]);
  const episode = useMemo(() => episodes.find((item) => item.vid === vid) || null, [episodes, vid]);
  const currentIndex = useMemo(() => episodes.findIndex((item) => item.vid === vid), [episodes, vid]);
  const prevEpisode = currentIndex > 0 ? episodes[currentIndex - 1] : null;
  const nextEpisode = useMemo(() => pickNextEpisode(episodes, vid, { autoNext: true }), [episodes, vid]);

  const playable = useMemo(() => {
    if (playRes.status !== 'ok' || !playRes.data) return null;
    return selectPlaybackSource(playRes.data.sources, { canPlayNativeHls: capabilities.nativeHls });
  }, [playRes.status, playRes.data, capabilities.nativeHls]);
  const directUrl = playable && playable.mode === 'direct' && playable.source ? playable.source.url : '';

  const qualityOptions = useMemo(() => {
    const base = SUPPORTED_QUALITIES.map((value) => ({ value, label: value === 'auto' ? '自动' : value.toUpperCase() }));
    if (quality && !base.some((option) => option.value === quality)) base.push({ value: quality, label: quality.toUpperCase() });
    return base;
  }, [quality]);

  // 切换剧集时重置瞬时状态
  useEffect(() => {
    setNotice('');
    setMediaError('');
    setAutoplayBlocked(false);
    setEnded(false);
    historyRecordedRef.current = false;
  }, [seriesId, vid, quality]);

  const persistProgress = useCallback(
    (video, { intent = 'sample', forceCompleted = false } = {}) => {
      if (!video || !seriesId || !vid) return null;
      const videoDuration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const episodeDuration = episode && Number.isFinite(episode.durationSec) && episode.durationSec > 0 ? episode.durationSec : 0;
      const durationSec = videoDuration || episodeDuration;
      let positionSec = Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0;
      const ratio = durationSec > 0 ? positionSec / durationSec : 0;
      const completed = forceCompleted || (durationSec > 0 && ratio >= 0.95);
      if (completed && durationSec > 0) positionSec = durationSec;
      const result = app.progress.saveProgress({
        seriesId,
        vid,
        vidIndex: episode ? episode.vidIndex : 0,
        positionSec,
        durationSec,
        completed,
        intent,
        series: series
          ? { title: series.title, coverUrl: series.coverUrl, totalEpisodes: series.totalEpisodes }
          : { title: '', coverUrl: '' },
      });
      if (result && result.ok === false) {
        setNotice((result.error && result.error.message) || '进度保存失败：本机存储不可用');
      }
      return result;
    },
    [app, series, episode, seriesId, vid],
  );

  const applyPendingResume = useCallback((video) => {
    const target = pendingResumeRef.current;
    if (!video || target === null || target === undefined) return;
    pendingResumeRef.current = null;
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    if (target > 0 && (!duration || target < duration - 1)) {
      try {
        video.currentTime = target;
        setNotice(`已从上次观看位置 ${formatTime(target)} 继续播放`);
      } catch {
        /* 个别浏览器在元数据未就绪时设置 currentTime 会抛错，忽略即可 */
      }
    }
  }, []);

  // 新的播放目标：按 core 的 computeResumePosition 计算续播位置（不直接信任本地存储的原始值）
  useEffect(() => {
    pendingResumeRef.current = null;
    if (!directUrl) return;
    const existing = app.progress.getProgress(seriesId, vid);
    if (existing && !existing.completed) {
      const episodeDuration = episode && Number.isFinite(episode.durationSec) ? episode.durationSec : 0;
      const position = computeResumePosition(existing, { durationSec: episodeDuration });
      if (position > 0) pendingResumeRef.current = position;
    }
    const video = videoRef.current;
    if (video && video.readyState >= 1) applyPendingResume(video);
  }, [directUrl, episode, seriesId, vid, app, applyPendingResume]);

  // 播放中每 5 秒保存一次进度（intent: 'sample'）
  useEffect(() => {
    if (!directUrl) return undefined;
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      if (video && !video.paused && !video.ended && video.readyState >= 1 && video.currentTime > 0) {
        persistProgress(video, { intent: 'sample' });
      }
    }, HISTORY_SAVE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [directUrl, persistProgress]);

  // 离开播放页时保存一次当前进度
  useEffect(() => {
    return () => {
      const video = videoRef.current;
      if (video && video.readyState >= 1 && !video.ended && video.currentTime > 0) {
        persistProgress(video, { intent: 'sample' });
      }
    };
  }, [persistProgress]);

  // 自动连播（来自上一集结束时的跳转 ?autoplay=1）：尝试自动播放；被浏览器拦截时给出提示
  useEffect(() => {
    if (!directUrl || !autoplayRequested) return undefined;
    const video = videoRef.current;
    if (!video) return undefined;
    let cancelled = false;
    const attempt = () => {
      if (cancelled) return;
      try {
        const promise = video.play();
        if (promise && typeof promise.catch === 'function') {
          promise.catch(() => {
            if (!cancelled) setAutoplayBlocked(true);
          });
        }
      } catch {
        setAutoplayBlocked(true);
      }
    };
    if (video.readyState >= 2) attempt();
    else video.addEventListener('canplay', attempt, { once: true });
    return () => {
      cancelled = true;
      video.removeEventListener('canplay', attempt);
    };
  }, [directUrl, autoplayRequested]);

  function handleLoadedMetadata() {
    applyPendingResume(videoRef.current);
  }

  function handlePlay() {
    if (historyRecordedRef.current) return;
    historyRecordedRef.current = true;
    app.library.recordWatch(series || { seriesId }, episode || { vid, vidIndex: 0 });
  }

  function handlePause() {
    const video = videoRef.current;
    if (video && !video.ended && video.readyState >= 1 && video.currentTime > 0) {
      persistProgress(video, { intent: 'sample' });
    }
  }

  function handleSeeked() {
    const video = videoRef.current;
    if (video && video.readyState >= 1) {
      persistProgress(video, { intent: 'seek' });
    }
  }

  function handleEnded() {
    const video = videoRef.current;
    if (video) persistProgress(video, { intent: 'sample', forceCompleted: true });
    setEnded(true);
    if (autoNextEnabled && nextEpisode) {
      navigate(watchHref(seriesId, nextEpisode.vid, { quality: queryQuality || undefined, autoplay: true }));
    }
  }

  function handleVideoError() {
    setMediaError('视频播放出错：播放地址可能已过期或网络不可用，请重试获取播放地址。');
  }

  function handleRetry() {
    setMediaError('');
    if (detailRes.status === 'error') detailRes.reload();
    if (playRes.status === 'error' || playRes.status === 'ok') playRes.reload();
  }

  function handleQualityChange(event) {
    const nextQuality = event.target.value;
    navigate(watchHref(seriesId, vid, { quality: nextQuality }));
  }

  if (!seriesId || !vid) {
    return (
      <div className="page">
        <EmptyState title="缺少播放参数" description="链接中缺少短剧或剧集标识，请返回详情页重新选择剧集。" actionLabel="返回首页" actionHref="#/" />
      </div>
    );
  }

  const title = (series && series.title) || '正在播放';
  const label = episode ? episodeLabel(episode) : '剧集';
  const qualityLinkOptions = { quality: queryQuality || undefined };

  return (
    <div className="page page-watch">
      <nav className="crumbs" aria-label="面包屑">
        <a href="#/">首页</a>
        <span aria-hidden="true">/</span>
        <a href={seriesHref(seriesId)}>{title}</a>
        <span aria-hidden="true">/</span>
        <span>{label}</span>
      </nav>

      <header className="watch-head">
        <h1>
          {title}
          {episode || playRes.status === 'ok' ? ` · ${label}` : ''}
        </h1>
        {episode && episode.title && episode.title !== label ? <p className="watch-subtitle">{episode.title}</p> : null}
      </header>

      <div className="player-layout">
        <section className="player-column" aria-label="播放器">
          {detailRes.status === 'error' && detailRes.error?.code !== 'NOT_FOUND' && episodes.length === 0 ? (
            <ErrorState title="剧集信息加载失败" error={detailRes.error} onRetry={handleRetry} />
          ) : playRes.status === 'loading' || playRes.status === 'idle' ? (
            <div className="player-stage">
              <div className="player-placeholder">
                <span className="spinner spinner-light" aria-hidden="true" />
                <p role="status">正在获取播放地址…</p>
              </div>
            </div>
          ) : playRes.status === 'error' ? (
            <ErrorState title="无法获取播放地址" error={playRes.error} onRetry={handleRetry} />
          ) : (
            <>
              <div className="player-stage">
                {directUrl ? (
                  <video
                    key={directUrl}
                    ref={videoRef}
                    className="player-video"
                    controls
                    playsInline
                    preload="metadata"
                    src={directUrl}
                    onLoadedMetadata={handleLoadedMetadata}
                    onPlay={handlePlay}
                    onPause={handlePause}
                    onSeeked={handleSeeked}
                    onEnded={handleEnded}
                    onError={handleVideoError}
                  />
                ) : (
                  <div className="player-placeholder" role="alert">
                    <Icon name="info" size={28} />
                    <h2>无法在浏览器中直接播放</h2>
                    <p>{playable ? unsupportedText(playable.reason) : unsupportedText('NO_SOURCE')}</p>
                  </div>
                )}
              </div>

              {mediaError ? (
                <div className="state-panel state-error player-alert" role="alert">
                  <p>{mediaError}</p>
                  <button type="button" className="btn btn-primary" onClick={handleRetry}>
                    重新获取播放地址
                  </button>
                </div>
              ) : null}

              {autoplayBlocked && directUrl ? (
                <p className="hint" role="status">
                  浏览器拦截了自动播放，请点击播放器上的播放按钮开始观看。
                </p>
              ) : null}

              {ended && directUrl ? (
                <div className="state-panel player-alert" role="status">
                  <h2>本集已播完</h2>
                  {autoNextEnabled && nextEpisode ? (
                    <p>正在为你切换到下一集…</p>
                  ) : nextEpisode ? (
                    <p>自动连播已在设置中关闭，可手动播放下一集。</p>
                  ) : (
                    <p>已是最后一集。</p>
                  )}
                  {nextEpisode && !(autoNextEnabled && nextEpisode) ? (
                    <a className="btn btn-primary" href={watchHref(seriesId, nextEpisode.vid, qualityLinkOptions)}>
                      播放下一集
                    </a>
                  ) : null}
                </div>
              ) : null}

              <p className="inline-status" role="status" aria-live="polite">
                {notice}
              </p>

              <div className="watch-nav">
                {prevEpisode ? (
                  <a className="btn" href={watchHref(seriesId, prevEpisode.vid, qualityLinkOptions)}>
                    <Icon name="prev" size={16} />
                    上一集
                  </a>
                ) : (
                  <button type="button" className="btn" disabled>
                    <Icon name="prev" size={16} />
                    上一集
                  </button>
                )}
                <a className="btn btn-ghost" href={seriesHref(seriesId)}>
                  选集 / 详情
                </a>
                {nextEpisode ? (
                  <a className="btn" href={watchHref(seriesId, nextEpisode.vid, qualityLinkOptions)}>
                    下一集
                    <Icon name="next" size={16} />
                  </a>
                ) : (
                  <button type="button" className="btn" disabled>
                    下一集
                    <Icon name="next" size={16} />
                  </button>
                )}
              </div>

              <p className="watch-notice">浏览器版不提供本地下载；进度与收藏保存在本机浏览器，未接入云同步。</p>
            </>
          )}
        </section>

        <aside className="watch-aside" aria-label="选集与播放选项">
          <div className="watch-aside-head">
            <h2>选集</h2>
            <span className="muted">{episodes.length > 0 ? `共 ${episodes.length} 集` : '剧集信息未加载'}</span>
          </div>
          {detailRes.status === 'loading' || detailRes.status === 'idle' ? (
            <LoadingState label="正在加载剧集列表…" />
          ) : null}
          {detailRes.status === 'error' ? (
            <p className="hint">剧集列表加载失败，仍可播放当前已知剧集；请检查服务端连接。</p>
          ) : null}
          {episodes.length > 0 ? (
            <ol className="episode-list-compact" aria-label="剧集列表">
              {episodes.map((item) => {
                const active = item.vid === vid;
                return (
                  <li key={item.vid}>
                    <a
                      className={`ep-button${active ? ' is-current' : ''}`}
                      href={watchHref(seriesId, item.vid, { quality: queryQuality || undefined })}
                      aria-current={active ? 'true' : undefined}
                      title={item.vidIndex > 0 ? `第 ${item.vidIndex} 集` : item.title || '剧集'}
                    >
                      {item.vidIndex > 0 ? item.vidIndex : item.title || '·'}
                    </a>
                  </li>
                );
              })}
            </ol>
          ) : null}

          <div className="watch-facts">
            <label className="field-inline" htmlFor="watch-quality">
              <span>清晰度</span>
              <select id="watch-quality" className="select select-sm" value={quality} onChange={handleQualityChange}>
                {qualityOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="field-inline">
              <span>播放方式</span>
              <span className={`pill ${playable && playable.mode === 'direct' ? 'pill-ok' : 'pill-muted'}`}>
                {playable && playable.mode === 'direct'
                  ? playable.kind === 'hls'
                    ? '浏览器原生 HLS'
                    : '浏览器原生 MP4'
                  : playRes.status === 'ok'
                    ? '当前浏览器不支持'
                    : '等待播放地址'}
              </span>
            </div>
            <div className="field-inline">
              <span>自动连播</span>
              <span className="muted">{autoNextEnabled ? '已开启' : '已关闭'}（可在设置中修改）</span>
            </div>
            <p className="hint">
              浏览器是否支持原生 HLS：{capabilities.nativeHls ? '支持' : '不支持'}；MediaSource：{capabilities.mediaSource ? '可用' : '不可用'}。
              本版本未内置 MSE/HLS 播放器。
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
