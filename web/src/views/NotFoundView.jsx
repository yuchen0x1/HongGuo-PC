import { EmptyState } from '../components/StateViews.jsx';

export default function NotFoundView({ route }) {
  const path = route && route.params && route.params.path ? route.params.path : '';
  return (
    <div className="page page-notfound">
      <EmptyState
        title="404 · 页面不存在"
        description={path ? `没有找到地址 ${path} 对应的页面，可能链接已失效或输入有误。` : '没有找到对应的页面，可能链接已失效或输入有误。'}
        actionLabel="返回首页"
        actionHref="#/"
      >
        <a className="btn btn-ghost" href="#/search">
          去搜索短剧
        </a>
      </EmptyState>
    </div>
  );
}
