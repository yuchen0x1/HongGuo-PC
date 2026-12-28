import { NAV_ITEMS } from '../router.mjs';
import Icon from './Icon.jsx';

// 桌面侧栏（>= 860px 显示；移动端隐藏，改由底部导航承担）。
export default function Sidebar({ route }) {
  return (
    <aside className="sidebar" aria-label="侧边导航">
      <a className="brand" href="#/" aria-label="红果短剧 网页版 首页">
        <span className="brand-mark" aria-hidden="true">
          <Icon name="play" size={18} />
        </span>
        <span className="brand-text">
          <strong>红果短剧</strong>
          <small>网页版</small>
        </span>
      </a>
      <nav className="sidebar-nav" aria-label="主导航">
        {NAV_ITEMS.map((item) => {
          const active = route.name === item.id;
          return (
            <a key={item.id} className="sidebar-link" href={item.href} aria-current={active ? 'page' : undefined}>
              <Icon name={item.icon} />
              <span>{item.label}</span>
            </a>
          );
        })}
      </nav>
      <div className="sidebar-foot">
        <a className="sidebar-link sidebar-link-quiet" href="#/about" aria-current={route.name === 'about' ? 'page' : undefined}>
          <Icon name="about" />
          <span>关于网页版</span>
        </a>
        <p className="sidebar-note">本机播放与收藏 · 未接入云同步</p>
      </div>
    </aside>
  );
}
