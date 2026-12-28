import { ROUTE_TITLES } from '../router.mjs';
import Icon from './Icon.jsx';

function pageTitle(route) {
  if (route.name === 'search') return route.params?.q ? '搜索' : '搜索';
  if (route.name === 'series') return '短剧详情';
  if (route.name === 'watch') return '播放';
  return ROUTE_TITLES[route.name] || '红果短剧';
}

// 顶部栏：移动端显示品牌（桌面端品牌在侧栏），右侧提供关于入口。
export default function TopBar({ route }) {
  return (
    <header className="topbar">
      <a className="topbar-brand" href="#/" aria-label="红果短剧 网页版 首页">
        <span className="brand-mark brand-mark-sm" aria-hidden="true">
          <Icon name="play" size={14} />
        </span>
        <span className="brand-text">
          <strong>红果短剧</strong>
          <small>网页版</small>
        </span>
      </a>
      <span className="topbar-title">{pageTitle(route)}</span>
      <div className="topbar-actions">
        <a className="topbar-link" href="#/about" aria-current={route.name === 'about' ? 'page' : undefined}>
          <Icon name="info" size={18} />
          <span>关于</span>
        </a>
      </div>
    </header>
  );
}
