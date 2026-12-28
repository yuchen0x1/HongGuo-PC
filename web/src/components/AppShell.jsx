import Sidebar from './Sidebar.jsx';
import BottomNav from './BottomNav.jsx';
import TopBar from './TopBar.jsx';

// 应用外壳：桌面侧栏 + 顶部栏；移动端顶部品牌 + 底部导航。
export default function AppShell({ route, children }) {
  function focusMain() {
    const main = document.getElementById('main-content');
    if (main && typeof main.focus === 'function') main.focus();
  }
  return (
    <div className="app-shell">
      <button type="button" className="skip-link" onClick={focusMain}>
        跳到主要内容
      </button>
      <Sidebar route={route} />
      <div className="app-column">
        <TopBar route={route} />
        <main id="main-content" className="app-main" tabIndex={-1}>
          {children}
        </main>
      </div>
      <BottomNav route={route} />
    </div>
  );
}
