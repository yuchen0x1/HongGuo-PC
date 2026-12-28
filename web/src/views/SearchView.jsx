import { useResource } from '../hooks/use-resource.mjs';
import { searchHref } from '../router.mjs';
import SearchBox from '../components/SearchBox.jsx';
import PosterGrid from '../components/PosterGrid.jsx';
import { EmptyState, ErrorState, SkeletonGrid } from '../components/StateViews.jsx';

export default function SearchView({ app, route }) {
  const q = (route.params.q || '').trim();
  const parsedPage = Number.parseInt(route.query.page || '1', 10);
  const page = Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;

  const resource = useResource(({ signal }) => app.services.search(q, page, { signal }), [q, page]);

  return (
    <div className="page page-search">
      <header className="page-head">
        <h1>搜索</h1>
        <p className="page-lead">输入关键词搜索短剧；搜索结果来自服务端配置的内容源，不会伪造内容。</p>
        <SearchBox initialValue={q} autoFocus={!q} size="lg" placeholder="搜索短剧、题材或关键词" />
      </header>

      {!q ? (
        <EmptyState
          title="输入关键词开始搜索"
          description="例如输入剧名或题材关键词后按回车。若服务端内容源未配置或上游不可用，搜索会提示错误或返回空结果。"
        />
      ) : null}

      {q && (resource.status === 'loading' || resource.status === 'idle') ? <SkeletonGrid label={`正在搜索“${q}”…`} /> : null}

      {q && resource.status === 'error' ? (
        <ErrorState title="搜索失败" error={resource.error} onRetry={resource.reload} />
      ) : null}

      {q && resource.status === 'ok' && resource.data ? (
        resource.data.items.length === 0 ? (
          <EmptyState
            title={`没有找到与“${q}”相关的短剧`}
            description="可以换个关键词重试，或确认服务端内容源是否已配置。"
            actionLabel="返回首页"
            actionHref="#/"
          />
        ) : (
          <>
            <div className="result-bar">
              <p>
                “{q}” 的搜索结果 · 第 {resource.data.page} 页 · 本页 {resource.data.items.length} 部
              </p>
            </div>
            <PosterGrid items={resource.data.items} ariaLabel={`“${q}” 的搜索结果`} />
            <nav className="pager" aria-label="搜索结果分页">
              {page > 1 ? (
                <a className="btn" href={searchHref(q, page - 1)}>
                  上一页
                </a>
              ) : (
                <span className="btn is-disabled" aria-disabled="true">
                  上一页
                </span>
              )}
              <span className="pager-status">第 {page} 页</span>
              {resource.data.hasMore ? (
                <a className="btn" href={searchHref(q, page + 1)}>
                  下一页
                </a>
              ) : (
                <span className="btn is-disabled" aria-disabled="true">
                  下一页
                </span>
              )}
            </nav>
          </>
        )
      ) : null}
    </div>
  );
}
