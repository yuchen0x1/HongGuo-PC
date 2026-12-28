import { useMemo, useState } from 'react';
import { useStore } from '../hooks/use-store.mjs';
import { watchHref } from '../router.mjs';
import { formatDateTime, formatTime } from '../format.mjs';
import Thumb from '../components/Thumb.jsx';
import Poster from '../components/Poster.jsx';
import { EmptyState } from '../components/StateViews.jsx';

export default function LibraryView({ app }) {
  const librarySnapshot = useStore(app.library);
  const progressSnapshot = useStore(app.progress);
  const [status, setStatus] = useState('');

  const favorites = useMemo(() => app.library.listFavorites(), [app, librarySnapshot]);
  const followed = useMemo(() => app.library.listFollowed(), [app, librarySnapshot]);
  const history = useMemo(() => app.library.listHistory(), [app, librarySnapshot]);
  const continueList = useMemo(() => app.progress.listContinue({ limit: 30 }), [app, progressSnapshot]);

  const isEmpty = favorites.length === 0 && followed.length === 0 && history.length === 0 && continueList.length === 0;

  function report(result, okText) {
    if (result && result.ok) setStatus(okText);
    else setStatus((result && result.error && result.error.message) || '操作失败，请稍后重试');
  }

  function handleRemoveFavorite(item) {
    report(app.library.setFavorite(item, false), `已取消收藏「${item.title || '短剧'}」`);
  }

  function handleRemoveFollowed(item) {
    report(app.library.setFollowed(item, false), `已取消追剧「${item.title || '短剧'}」`);
  }

  function handleRemoveHistory(entry) {
    report(app.library.removeHistory(entry.seriesId), `已移除观看历史「${entry.title || '短剧'}」`);
  }

  function handleRemoveContinue(entry) {
    report(app.progress.removeEntry(entry.seriesId, entry.vid), `已移除续播记录「${entry.title || '短剧'}」`);
  }

  return (
    <div className="page page-library">
      <header className="page-head">
        <h1>资料库</h1>
        <p className="page-lead">收藏、追剧、观看历史与续播记录都保存在本机浏览器（localStorage），不会上传到云端。</p>
      </header>

      <p className="inline-status" role="status" aria-live="polite">
        {status}
      </p>

      {isEmpty ? (
        <EmptyState
          title="资料库还是空的"
          description="在短剧详情页点击「收藏」或「追剧」，或开始观看一部短剧后，这里会出现你的本机记录。"
          actionLabel="去首页看看"
          actionHref="#/"
        />
      ) : null}

      {continueList.length > 0 ? (
        <section className="section" aria-labelledby="lib-continue-title">
          <div className="section-head">
            <h2 id="lib-continue-title">续播列表</h2>
            <span className="muted">{continueList.length} 条</span>
          </div>
          <ul className="continue-list">
            {continueList.map((item) => (
              <li key={`${item.seriesId}:${item.vid}`}>
                <article className="list-row">
                  <Thumb coverUrl={item.coverUrl} title={item.title} href={watchHref(item.seriesId, item.vid)} />
                  <div className="list-main">
                    <a className="list-title" href={watchHref(item.seriesId, item.vid)}>
                      {item.title || '未命名短剧'}
                    </a>
                    <p className="list-meta">
                      {item.vidIndex > 0 ? `第 ${item.vidIndex} 集` : '上次观看'} · 看到 {formatTime(item.positionSec)}
                      {item.durationSec > 0 ? ` / ${formatTime(item.durationSec)}` : ''}（{item.percent}%）
                      {item.updatedAt > 0 ? ` · ${formatDateTime(item.updatedAt)}` : ''}
                    </p>
                    <progress className="progress" max="100" value={item.percent} aria-label={`观看进度 ${item.percent}%`} />
                  </div>
                  <div className="list-actions">
                    <a className="btn btn-primary btn-sm" href={watchHref(item.seriesId, item.vid)}>
                      继续播放
                    </a>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => handleRemoveContinue(item)}>
                      移除
                    </button>
                  </div>
                </article>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {favorites.length > 0 ? (
        <section className="section" aria-labelledby="lib-fav-title">
          <div className="section-head">
            <h2 id="lib-fav-title">收藏</h2>
            <span className="muted">{favorites.length} 部</span>
          </div>
          <ul className="library-grid">
            {favorites.map((item) => (
              <li className="library-card" key={item.seriesId}>
                <Poster series={item} />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => handleRemoveFavorite(item)} aria-label={`取消收藏 ${item.title || '短剧'}`}>
                  取消收藏
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {followed.length > 0 ? (
        <section className="section" aria-labelledby="lib-follow-title">
          <div className="section-head">
            <h2 id="lib-follow-title">追剧</h2>
            <span className="muted">{followed.length} 部</span>
          </div>
          <ul className="library-grid">
            {followed.map((item) => (
              <li className="library-card" key={item.seriesId}>
                <Poster series={item} />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => handleRemoveFollowed(item)} aria-label={`取消追剧 ${item.title || '短剧'}`}>
                  取消追剧
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {history.length > 0 ? (
        <section className="section" aria-labelledby="lib-history-title">
          <div className="section-head">
            <h2 id="lib-history-title">观看历史</h2>
            <span className="muted">{history.length} 条</span>
          </div>
          <ul className="history-list">
            {history.map((entry) => (
              <li key={entry.seriesId}>
                <article className="list-row">
                  <Thumb coverUrl={entry.coverUrl} title={entry.title} href={watchHref(entry.seriesId, entry.lastVid)} />
                  <div className="list-main">
                    <a className="list-title" href={watchHref(entry.seriesId, entry.lastVid)}>
                      {entry.title || '未命名短剧'}
                    </a>
                    <p className="list-meta">
                      最近观看：{entry.lastVidIndex > 0 ? `第 ${entry.lastVidIndex} 集` : '剧集'}
                      {entry.lastPlayedAt > 0 ? ` · ${formatDateTime(entry.lastPlayedAt)}` : ''}
                    </p>
                  </div>
                  <div className="list-actions">
                    <a className="btn btn-sm" href={watchHref(entry.seriesId, entry.lastVid)}>
                      继续播放
                    </a>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => handleRemoveHistory(entry)} aria-label={`移除观看历史 ${entry.title || '短剧'}`}>
                      移除
                    </button>
                  </div>
                </article>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="page-footnote">提示：清除浏览器站点数据或更换设备后，以上记录不会保留；云同步（HongGuo Sync）尚未在网页版启用。</p>
    </div>
  );
}
