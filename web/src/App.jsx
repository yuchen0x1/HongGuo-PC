import { useEffect, useState } from 'react';
import { parseHash, ROUTE_TITLES } from './router.mjs';
import { useStore } from './hooks/use-store.mjs';
import { applyDocumentTheme, resolveTheme } from './theme.mjs';
import AppShell from './components/AppShell.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import HomeView from './views/HomeView.jsx';
import SearchView from './views/SearchView.jsx';
import SeriesView from './views/SeriesView.jsx';
import WatchView from './views/WatchView.jsx';
import LibraryView from './views/LibraryView.jsx';
import SettingsView from './views/SettingsView.jsx';
import AboutView from './views/AboutView.jsx';
import NotFoundView from './views/NotFoundView.jsx';

const BASE_TITLE = '红果短剧 · 网页版';

function routeTitle(route) {
  const name = ROUTE_TITLES[route.name] || '';
  if (!name) return BASE_TITLE;
  if (route.name === 'home') return BASE_TITLE;
  return `${name} · ${BASE_TITLE}`;
}

export default function App({ app }) {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  const settings = useStore(app.settings);

  // hash 路由：监听 hashchange（前进/后退/手动输入均可）
  useEffect(() => {
    const handleHashChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // 主题：设置（system/light/dark）+ 系统偏好（跟随系统时监听 matchMedia 变化）
  useEffect(() => {
    let mediaQuery = null;
    try {
      mediaQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    } catch {
      mediaQuery = null;
    }
    const apply = () => applyDocumentTheme(resolveTheme(settings.theme, Boolean(mediaQuery && mediaQuery.matches)));
    apply();
    if (!mediaQuery) return undefined;
    if (settings.theme !== 'system') return undefined;
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', apply);
      return () => mediaQuery.removeEventListener('change', apply);
    }
    if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(apply);
      return () => mediaQuery.removeListener(apply);
    }
    return undefined;
  }, [settings.theme]);

  // 多标签页同步：其它标签页修改 localStorage 时重新读取（只同步本机数据）
  useEffect(() => {
    const handleStorage = (event) => {
      if (event && event.key !== null && typeof event.key === 'string' && !event.key.startsWith('hongguo.web.v1.')) return;
      app.library.reload();
      app.settings.reload();
      app.progress.reload();
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [app]);

  // 路由切换：更新标题并回到顶部
  const routeKey = `${route.name}|${route.params?.id || ''}|${route.params?.seriesId || ''}|${route.params?.vid || ''}|${route.params?.q || ''}|${route.query?.page || ''}`;
  useEffect(() => {
    document.title = routeTitle(route);
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    } catch {
      /* 忽略不支持 scrollTo 选项的环境 */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);

  let page = null;
  switch (route.name) {
    case 'home':
      page = <HomeView app={app} route={route} />;
      break;
    case 'search':
      page = <SearchView app={app} route={route} />;
      break;
    case 'series':
      page = <SeriesView app={app} route={route} />;
      break;
    case 'watch':
      page = <WatchView app={app} route={route} />;
      break;
    case 'library':
      page = <LibraryView app={app} route={route} />;
      break;
    case 'settings':
      page = <SettingsView app={app} route={route} />;
      break;
    case 'about':
      page = <AboutView app={app} route={route} />;
      break;
    default:
      page = <NotFoundView route={route} />;
  }

  return (
    <ErrorBoundary>
      <AppShell route={route}>{page}</AppShell>
    </ErrorBoundary>
  );
}
