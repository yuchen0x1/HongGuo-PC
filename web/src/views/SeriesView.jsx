import { useMemo, useState } from 'react';
import { useStore } from '../hooks/use-store.mjs';
import { useResource } from '../hooks/use-resource.mjs';
import { watchHref } from '../router.mjs';
import { episodeLabel, formatDate, formatTime } from '../format.mjs';
import Poster from '../components/Poster.jsx';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews.jsx';
import Icon from '../components/Icon.jsx';

export default function SeriesView({ app, route }) {
  const id = (route.params.id || '').trim();
  const librarySnapshot = useStore(app.library);
  const progressSnapshot = useStore(app.progress);
  const resource = useResource(({ signal }) => app.services.series(id, { signal }), [id]);
  const [statusMessage, setStatusMessage] = useState('');

  const favorite = useMemo(() => app.library.isFavorite(id), [app, librarySnapshot, id]);
  const followed = useMemo(() => app.library.isFollowed(id), [app, librarySnapshot, id]);
  const progressMap = useMemo(() => app.progress.getSeriesProgressMap(id), [app, progressSnapshot, id]);
  const resumeEntry = useMemo(() => app.progress.getResumeForSeries(id), [app, progressSnapshot, id]);

  const series = resource.status === 'ok' && resource.data ? resource.data.series : null;
  const episodes = resource.status === 'ok' && resource.data ? resource.data.episodes : [];
  const watchedCount = useMemo(() => episodes.filter((episode) => progressMap[episode.vid]?.completed).length, [episodes, progressMap]);

  function report(result, successText) {
    if (result && result.ok) setStatusMessage(successText);
    else setStatusMessage((result && result.error && result.error.message) || '保存失败，请稍后重试');
  }

  function handleToggleFavorite() {
    if (!series) return;
    const result = app.library.setFavorite(series, !favorite);
    report(result, favorite ? '已取消收藏' : '已加入收藏（保存在本机浏览器）');
  }

  function handleToggleFollowed() {
    if (!series) return;
    const result = app.library.setFollowed(series, !followed);
    report(result, followed ? '已取消追剧' : '已加入追剧（保存在本机浏览器）');
  }

  if (!id) {
    return (
      <div className="page">
        <EmptyState title="缺少短剧标识" description="链接不完整，请返回首页重新选择短剧。" actionLabel="返回首页" actionHref="#/" />
      </div>
    );
  }

  if (resource.status === 'loading' || resource.status === 'idle') {
    return (
      <div className="page">
        <nav className="crumbs" aria-label="面包屑">
          <a href="#/">首页</a>
          <span aria-hidden="true">/</span>
          <span>短剧详情</span>
        </nav>
        <LoadingState label="正在加载短剧详情…" />
      </div>
    );
  }

  if (resource.status === 'error') {
    const error = resource.error || {};
    const notFound = error.code === 'NOT_FOUND';
    return (
      <div className="page">
        <nav className="crumbs" aria-label="面包屑">
          <a href="#/">首页</a>
          <span aria-hidden="true">/</span>
          <span>短剧详情</span>
        </nav>
        {notFound ? (
          <EmptyState
            title="未找到这部短剧"
            description={error.message || '服务端没有返回该短剧的信息，可能已下架或 ID 有误。'}
            actionLabel="去搜索"
            actionHref="#/search"
          />
        ) : (
          <ErrorState title="短剧详情加载失败" error={error} onRetry={resource.reload} />
        )}
      </div>
    );
  }

  const title = (series && series.title) || '未命名短剧';

  return (
    <div className="page page-series">
      <nav className="crumbs" aria-label="面包屑">
        <a href="#/">首页</a>
        <span aria-hidden="true">/</span>
        <span>{title}</span>
      </nav>

      <article className="series-hero" aria-labelledby="series-title">
        <div className="series-cover">
          <Poster series={series} showTitle={false} link={false} />
        </div>
        <div className="series-info">
          <h1 id="series-title">{title}</h1>
          <p className="series-meta">
            {episodes.length > 0 ? `服务端返回 ${episodes.length} 集` : '暂无剧集列表'}
            {series.totalEpisodes > 0 ? ` · 标称共 ${series.totalEpisodes} 集` : ''}
            {watchedCount > 0 ? ` · 本机已看完 ${watchedCount} 集` : ''}
            {series.updatedAt > 0 ? ` · 更新于 ${formatDate(series.updatedAt)}` : ''}
          </p>
          <p className="series-summary">{series.summary || '服务端未提供简介。'}</p>

          <div className="series-actions">
            {resumeEntry ? (
              <a className="btn btn-primary" href={watchHref(series.seriesId, resumeEntry.vid)}>
                <Icon name="play" size={16} />
                继续播放 · {episodeLabel(resumeEntry)}
                {resumeEntry.positionSec > 0 ? ` · 看到 ${formatTime(resumeEntry.positionSec)}` : ''}
              </a>
            ) : episodes.length > 0 ? (
              <a className="btn btn-primary" href={watchHref(series.seriesId, episodes[0].vid)}>
                <Icon name="play" size={16} />
                从第 1 集开始播放
              </a>
            ) : null}
            <button type="button" className="btn" aria-pressed={favorite} onClick={handleToggleFavorite}>
              <Icon name="bookmark" size={16} />
              {favorite ? '已收藏' : '收藏'}
            </button>
            <button type="button" className="btn" aria-pressed={followed} onClick={handleToggleFollowed}>
              <Icon name="clock" size={16} />
              {followed ? '已追剧' : '追剧'}
            </button>
          </div>
          <p className="inline-status" role="status" aria-live="polite">
            {statusMessage}
          </p>
          <p className="hint">收藏与追剧保存在本机浏览器；浏览器版仅提供在线播放，不提供本地下载。</p>
        </div>
      </article>

      <section className="section" aria-labelledby="episodes-title">
        <div className="section-head">
          <h2 id="episodes-title">选集</h2>
          <span className="muted">共 {episodes.length} 集</span>
        </div>
        {episodes.length === 0 ? (
          <EmptyState title="暂无剧集" description="服务端尚未返回这部剧的剧集列表，可能内容源未配置或上游暂不可用。" />
        ) : (
          <ol className="episode-grid">
            {episodes.map((episode) => {
              const progress = progressMap[episode.vid];
              const completed = Boolean(progress && progress.completed);
              const ratio = progress && progress.durationSec > 0 ? Math.min(1, Math.max(0, progress.positionSec / progress.durationSec)) : 0;
              const percent = Math.round(ratio * 100);
              const statusText = completed ? '已看完' : percent > 0 ? `看到 ${formatTime(progress.positionSec)}（${percent}%）` : progress ? '已开始' : '';
              const subTitle = episode.title && episode.title !== `第${episode.vidIndex}集` ? episode.title : '';
              return (
                <li key={episode.vid}>
                  <a className={`episode-card${completed ? ' is-done' : ''}${percent > 0 && !completed ? ' is-progress' : ''}`} href={watchHref(series.seriesId, episode.vid)}>
                    <span className="episode-no">{episodeLabel(episode)}</span>
                    {subTitle ? <span className="episode-sub">{subTitle}</span> : null}
                    <span className="episode-state">
                      {statusText || (episode.durationSec > 0 ? formatTime(episode.durationSec) : '未观看')}
                    </span>
                    {percent > 0 && !completed ? <progress className="progress" max="100" value={percent} aria-label={`第 ${episode.vidIndex} 集观看进度 ${percent}%`} /> : null}
                  </a>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {series.sourceIds && series.sourceIds.length > 0 ? (
        <section className="section" aria-labelledby="series-sources-title">
          <div className="section-head">
            <h2 id="series-sources-title">内容来源</h2>
          </div>
          <p className="muted">服务端标记的来源：{series.sourceIds.join('、')}（仅作信息展示，浏览器版不直接访问来源）</p>
        </section>
      ) : null}

      <div className="section">
        <a className="btn btn-ghost" href="#/">
          <Icon name="prev" size={16} />
          返回首页
        </a>
      </div>
    </div>
  );
}
