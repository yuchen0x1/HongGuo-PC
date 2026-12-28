import { NAV_ITEMS } from '../router.mjs';
import Icon from './Icon.jsx';

// 移动端底部导航（< 860px 显示）；安全区由 CSS env(safe-area-inset-bottom) 处理。
export default function BottomNav({ route }) {
  return (
    <nav className="bottom-nav" aria-label="底部导航">
      {NAV_ITEMS.map((item) => {
        const active = route.name === item.id;
        return (
          <a key={item.id} className="bottom-nav-item" href={item.href} aria-current={active ? 'page' : undefined}>
            <Icon name={item.icon} size={22} />
            <span>{item.label}</span>
          </a>
        );
      })}
    </nav>
  );
}
