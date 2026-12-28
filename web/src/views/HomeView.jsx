import { useMemo } from 'react';
import { useStore } from '../hooks/use-store.mjs';
import { useResource } from '../hooks/use-resource.mjs';
import { watchHref } from '../router.mjs';
import { formatTime } from '../format.mjs';
import SearchBox from '../components/SearchBox.jsx';
import PosterGrid from '../components/PosterGrid.jsx';
import SectionRow from '../components/SectionRow.jsx';
import Thumb from '../components/Thumb.jsx';
import { EmptyState, ErrorState, SkeletonShelf } from '../components/StateViews.jsx';

function HealthPill({ resource }) {
  if (resource.status === 'loading' || resource.status === 'idle') {
    return <span className="pill pill-muted">正在检查服务端状态…</span>;
  }
  if (resource.status === 'error') {
    return (
      <span className="health-row">
        <span className="pill pill-warn" title={resource.error?.message || '服务端未连接'}>
          服务端未连接
        </span>
        <span className="health-hint">请确认网页服务端已启动（/api/health 不可达）；仍可进行本机资料库操作。</span>
        <button type="button" className="btn btn-ghost btn-sm btn-on-dark" onClick={resource.reload}>
          重试
        </button>
      </span>
    );
  }
  const health = resource.data || {};
  const healthy = health.status === 'ok';
  return (
    <span className="health-row">
      <span className={`pill ${healthy ? 'pill-ok' : 'pill-warn'}`}>{healthy ? '服务端在线' : '服务端状态异常'}</span>
      <span className="health-hint">
        {health.version ? `服务端版本 ${health.version}` : '版本未知'}
        {health.protocol?.core ? ` · 核心协议 ${health.protocol.core}` : ''}
      </span>
    </span>
  );
}

export default function HomeView({ app }) {
  const library = useStore(app.library);
  const progress = useStore(app.progress);
  const homeResource = useResource(({ signal }) => app.services.home({ signal }), []);
  const healthResource = useResource(({ signal }) => app.services.health({ signal }), []);

  const favorites = useMemo(() => app.library.listFavorites(), [app, library]);
  const continueList = useMemo(() => app.progress.listContinue({ limit: 12 }), [app, progress]);

  const sections = homeResource.status === 'ok' && homeResource.data ? homeResource.data.sections : [];
  const hasShelfContent = sections.some((section) => Array.isArray(section.items) && section.items.length > 0);

  return (
    <div className="page page-home">
      <section className="hero" aria-labelledby="hero-title">
        <p className="eyebrow">RED CINEMA · 浏览器版</p>
        <h1 id="hero-title">在浏览器里，接着看红果短剧</h1>
        <p className="hero-lead">
          搜索、浏览与在线播放短剧。收藏、追剧、观看历史和续播进度保存在本机浏览器，不需要安装客户端。
        </p>
        <SearchBox size="lg" placeholder="搜索短剧、题材或关键词" />
        <div className="hero-meta">
          <HealthPill resource={healthResource} />
        </div>
      </section>

      {continueList.length > 0 ? (
        <section className="section" aria-labelledby="home-continue-title">
          <div className="section-head">
            <h2 id="home-continue-title">继续观看</h2>
            <a className="text-link" href="#/library">
              查看全部
            </a>
          </div>
          <ul className="continue-grid">
            {continueList.map((item) => (
              <li key={`${item.seriesId}:${item.vid}`}>
                <article className="continue-card">
                  <Thumb coverUrl={item.coverUrl} title={item.title} href={watchHref(item.seriesId, item.vid)} />
                  <div className="continue-main">
                    <a className="continue-title" href={watchHref(item.seriesId, item.vid)}>
                      {item.title || '未命名短剧'}
                    </a>
                    <p className="continue-meta">
                      {item.vidIndex > 0 ? `第 ${item.vidIndex} 集` : '上次观看'} · 看到 {formatTime(item.positionSec)}
                      {item.durationSec > 0 ? ` / ${formatTime(item.durationSec)}` : ''}
                    </p>
                    <progress className="progress" max="100" value={item.percent} aria-label={`观看进度 ${item.percent}%`} />
                    <a className="btn btn-primary btn-sm" href={watchHref(item.seriesId, item.vid)}>
                      继续播放
                    </a>
                  </div>
                </article>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {favorites.length > 0 ? (
        <section className="section" aria-labelledby="home-fav-title">
          <div className="section-head">
            <h2 id="home-fav-title">我的收藏</h2>
            <a className="text-link" href="#/library">
              管理收藏
            </a>
          </div>
          <PosterGrid items={favorites} ariaLabel="我的收藏" />
        </section>
      ) : null}

      <section className="section" aria-labelledby="home-shelf-title">
        <div className="section-head">
          <h2 id="home-shelf-title">内容架</h2>
          <span className="muted">来自服务端 /api/catalog/home</span>
        </div>
        {homeResource.status === 'loading' || homeResource.status === 'idle' ? <SkeletonShelf /> : null}
        {homeResource.status === 'error' ? (
          <ErrorState title="内容架加载失败" error={homeResource.error} onRetry={homeResource.reload} />
        ) : null}
        {homeResource.status === 'ok' && !hasShelfContent ? (
          <EmptyState
            title="暂无可展示的内容架"
            description="服务端内容源未配置或暂不可用，可直接搜索你想看的短剧。搜索与播放依赖服务端已配置的内容源。"
            actionLabel="去搜索"
            actionHref="#/search"
          />
        ) : null}
        {homeResource.status === 'ok' && hasShelfContent
          ? sections
              .filter((section) => Array.isArray(section.items) && section.items.length > 0)
              .map((section) => <SectionRow key={section.id || section.title} section={section} />)
          : null}
      </section>

      <p className="page-footnote">
        网页版说明：不提供本地下载；播放依赖服务端返回的播放源与浏览器原生解码能力；收藏、进度与设置仅保存在本机浏览器，未接入云同步。
      </p>
    </div>
  );
}
