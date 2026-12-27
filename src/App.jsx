import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { Film, Download, Settings, Play, Home as HomeIcon, Search, Clock, User, Megaphone, Bookmark, Flame } from './components/icons';
import HomePage from './components/Home';
import Browse from './components/Browse';
import DramaFeed from './components/DramaFeed';
import HongguoDownload from './components/HongguoDownload';
import Player from './components/Player';
import WatchHistory from './components/WatchHistory';
import ReleaseCalendar from './components/ReleaseCalendar';
import DownloadManager from './components/DownloadManager';
import AccountManagement from './components/AccountManagement';
import SettingsPage from './components/Settings';
import UpdateCheckSettings from './components/UpdateCheckSettings';
import ReleaseNotesList from './components/ReleaseNotesList';
import SeriesDetail from './components/SeriesDetail';
import PageMenu from './components/PageMenu';
import { initializeTheme } from './theme';
import useStealthWindow from './components/useStealthWindow';
import './components/StealthWindow.css';
import AppUpdateNotice from './components/AppUpdateNotice';
import CommandPalette from './components/CommandPalette';
import Backdrop from './components/Backdrop';
import TitleBar from './components/TitleBar';
import brandIcon from '../build/icon.ico';
import { useI18n } from './i18n.js';

const SIDEBAR_COLLAPSED_KEY = 'hongguo:sidebar-collapsed';
function readSidebarCollapsed() {
  try { return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'; } catch { return false; }
}
function PanelLeftIcon({ size = 16 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="2.5" /><path d="M9.5 3v18" /><path d="M14 9l2 3-2 3" />
  </svg>;
}

function MoreIcon({ size = 16 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" />
  </svg>;
}

// ============================================================
// 统一路由表：新增页面只改本文件
//   1) GROUPS 里确认所属分组（或新增分组）
//   2) ROUTES 里追加一条 { id, label, labelKey, icon, group, render }
// 侧栏、页签、工具栏位置与页面渲染都由这里派生，App 不再 switch 页面。
// （路由表必须留在 App.jsx 内：既有测试桩按组件导入名渲染页面。）
// ============================================================
const ROUTES = [
  { id: 'home', label: '首页', labelKey: 'nav.home', icon: HomeIcon, group: 'home',
    render: ctx => <HomePage active={ctx.active} onNavigate={ctx.navigate} /> },
  { id: 'browse', label: '发现短剧', labelKey: 'nav.browse', icon: Film, group: 'discover',
    render: ctx => <Browse active={ctx.active} onNavigate={ctx.navigate} /> },
  { id: 'feed', label: '热播推荐', labelKey: 'nav.feed', icon: Flame, group: 'discover',
    render: ctx => ctx.active ? <DramaFeed onNavigate={ctx.navigate} /> : null },
  { id: 'detail', label: '剧集详情', labelKey: 'nav.detail', icon: Film, group: 'discover', hidden: true,
    render: ctx => <SeriesDetail active={ctx.active} seriesId={ctx.detailSeriesId} onNavigate={ctx.navigate} onBack={ctx.onDetailBack} backLabel={ctx.detailBackLabel} /> },
  { id: 'download', label: '搜索与下载', labelKey: 'nav.download', icon: Search, group: 'download',
    render: ctx => <HongguoDownload active={ctx.active} onNavigate={ctx.navigate} seedTerm={ctx.searchSeed} /> },
  { id: 'player', label: '我的剧库', labelKey: 'nav.player', icon: Play, group: 'player',
    render: ctx => ctx.playerMounted ? (
      <Player
        portrait={ctx.layout === 'portrait'}
        episodesOpen={ctx.episodesOpen}
        setEpisodesOpen={ctx.setEpisodesOpen}
        actionsHidden={ctx.actionsHidden || (ctx.borderless && ctx.layout === 'portrait')}
        active={ctx.active}
        target={ctx.playerTarget}
        onSeriesSelected={ctx.onSeriesSelected}
        onFloatingChange={ctx.setFloatingPlayer}
        onNavigate={ctx.navigate}
      />
    ) : null },
  { id: 'history', label: '观看记录', labelKey: 'nav.history', icon: Clock, group: 'activity',
    render: ctx => <WatchHistory active={ctx.active} onNavigate={ctx.navigate} /> },
  { id: 'calendar', label: '收藏与上新', labelKey: 'nav.calendar', icon: Bookmark, group: 'activity',
    render: ctx => <ReleaseCalendar opening={ctx.calendarOpening} active={ctx.active} onPlay={ctx.onCalendarPlay} /> },
  { id: 'manager', label: '下载管理', labelKey: 'nav.manager', icon: Download, group: 'manager', render: ctx => <DownloadManager active={ctx.active} onNavigate={ctx.navigate} /> },
  { id: 'account', label: '登录账号', labelKey: 'nav.account', icon: User, group: 'account', render: ctx => <AccountManagement active={ctx.active} /> },
  { id: 'settings', label: '设置', labelKey: 'nav.settings', icon: Settings, group: 'settings',
    render: ctx => <SettingsPage active={ctx.active} preview={ctx.appInfo?.preview} appInfo={ctx.appInfo} /> },
  { id: 'announcements', label: '更新日志', labelKey: 'nav.announcements', icon: Megaphone, group: 'settings',
    render: ctx => (
      <div className="settings-container">
        <div className="settings-header"><Megaphone size={22} /><div><h2>{ctx.t('announcements.title', '更新日志')}</h2><p className="page-description">{ctx.t('announcements.subtitle', '检查新版本，查看每个版本更新了什么。')}</p></div></div>
        <section className="settings-card" aria-label={ctx.t('announcements.title', '检测更新设置')}>
          {ctx.appInfo?.preview ? <p className="settings-hint">{ctx.t('nav.preview', '功能预览')} {ctx.t('announcements.subtitle', '不接收正式版更新。')}</p> : <UpdateCheckSettings />}
        </section>
        <section className="settings-card" aria-label="版本更新日志">
          <ReleaseNotesList />
        </section>
      </div>
    ) },
];

const GROUPS = [
  { id: 'home', label: '首页', labelKey: 'nav.home', icon: HomeIcon, section: '浏览' },
  { id: 'discover', label: '发现', labelKey: 'nav.discover', icon: Film, section: '浏览' },
  { id: 'download', label: '搜索与下载', labelKey: 'nav.download', icon: Search, section: '浏览' },
  { id: 'player', label: '我的剧库', labelKey: 'nav.player', icon: Play, section: '内容' },
  { id: 'activity', label: '观看动态', labelKey: 'nav.activity', icon: Clock, section: '内容' },
  { id: 'manager', label: '下载管理', labelKey: 'nav.manager', icon: Download, section: '任务' },
  { id: 'account', label: '账号', labelKey: 'nav.account', icon: User, section: '工具' },
  { id: 'settings', label: '设置', labelKey: 'nav.settings', icon: Settings, section: '工具' },
];

const TOOL_SECTION = '工具';
const routeById = new Map(ROUTES.map(route => [route.id, route]));
const groupById = new Map(GROUPS.map(group => [group.id, group]));

function getGroupForPage(pageId) {
  const route = routeById.get(pageId);
  return route ? groupById.get(route.group) || null : null;
}

function getTabsForGroup(group) {
  if (!group) return [];
  return ROUTES
    .filter(route => route.group === group.id && !route.hidden)
    .map(route => ({ id: route.id, label: route.label, labelKey: route.labelKey, icon: route.icon, group: route.group }));
}

function renderRoute(pageId, ctx) {
  const route = routeById.get(pageId) || routeById.get('download');
  return route.render(ctx);
}

const visibleRoutes = ROUTES.filter(route => !route.hidden);
function withPages(group) {
  return { ...group, pages: visibleRoutes.filter(route => route.group === group.id).map(route => route.id) };
}
const NAV_GROUPS = GROUPS.filter(group => group.section !== TOOL_SECTION).map(withPages);
const FOOTER_NAV_GROUPS = GROUPS.filter(group => group.section === TOOL_SECTION).map(withPages);
const ALL_NAV_GROUPS = [...NAV_GROUPS, ...FOOTER_NAV_GROUPS];
const SIDEBAR_SECTIONS = ['浏览', '内容', '任务'].map(section => ({
  section,
  groups: NAV_GROUPS.filter(group => group.section === section),
}));

function ToolbarMore({ children }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const outside = event => { if (!root.current?.contains(event.target)) setOpen(false); };
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return <div className={`toolbar-more ${open ? 'is-open' : ''}`} ref={root}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button type="button" className="toolbar-more-trigger" ref={trigger}
      aria-label="更多窗口与播放操作" aria-expanded={open}
      aria-controls={open ? 'toolbar-more-menu' : undefined} title="更多操作"
      onClick={() => setOpen(value => !value)}>
      <MoreIcon size={17} /><span>更多</span>
    </button>
    <div id="toolbar-more-menu" className="toolbar-more-menu" role="group" aria-label="窗口与播放操作"
      onClick={event => {
        if (!event.target.closest('button')) return;
        if (event.currentTarget.contains(event.currentTarget.ownerDocument.activeElement)) trigger.current?.focus();
        setOpen(false);
      }}>
      {children}
    </div>
  </div>;
}

const MENU = visibleRoutes.map(route => ({ id: route.id, label: route.label, labelKey: route.labelKey, icon: route.icon, group: route.group }));


export default function App() {
  const localeApi = typeof useI18n === 'function' ? useI18n() : { locale: 'zh-CN', t: (_key, fallback) => fallback };
  const { t, locale = 'zh-CN' } = localeApi;
  const { stealthMode, toggleStealth, stealthError } = useStealthWindow();
  useLayoutEffect(() => initializeTheme(), []);
  const [layout, setLayout] = useState('landscape');
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [actionsHidden, setActionsHidden] = useState(false);
  const [borderless, setBorderless] = useState(false);
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const layoutLock = useRef(false);
  const [page, setPage] = useState('home');
  const pageRef = useRef('home');
  const calendarRequest = useRef(0);
  const calendarOpeningRef = useRef(false);
  const [calendarOpening, setCalendarOpening] = useState('');
  const [visited, setVisited] = useState(['home']);
  const [storageError, setStorageError] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [searchSeed, setSearchSeed] = useState('');
  const [appInfo, setAppInfo] = useState(null); // { version, brand, appName }
  const [windowState, setWindowState] = useState({ maximized: false, comp: null });
  const handleWindowState = useCallback((patch) => {
    if (!patch) return;
    setWindowState(prev => ({ ...prev, ...patch }));
  }, []);
  const [playerMounted, setPlayerMounted] = useState(false);
  const floatingPlayer = useRef(false);
  const setFloatingPlayer = useCallback(value => { floatingPlayer.current = value; }, []);
  const [playerTarget, setPlayerTarget] = useState(null); // 浏览页点播 -> 播放页选中
  const [detailSeriesId, setDetailSeriesId] = useState(''); // 独立详情页当前剧集（真实 series_id）
  const [detailReturnPage, setDetailReturnPage] = useState('browse');
  const rememberPlayerSeries = useCallback((seriesId) => {
    // 保留命令时间戳避免重复初始化；重新挂载时只按当前系列的最新断点恢复。
    setPlayerTarget(target => ({ seriesId, resume: true, autoplay: false, ts: target?.ts }));
  }, []);

  useEffect(() => {
    window.electronAPI.getWindowLayout?.().then(setLayout);
    window.electronAPI.getAlwaysOnTop?.().then(setAlwaysOnTop);
    window.electronAPI.getAppInfo().then((info) => {
      setAppInfo(info);
    });
  }, []);

  // Ctrl+K 全局搜索；输入框聚焦时不抢占。
  useEffect(() => {
    if (typeof window.addEventListener !== 'function') return undefined; // 测试桩无事件监听
    const onKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && (event.key === 'k' || event.key === 'K')) {
        const target = event.target;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        event.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed(value => {
      try { window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, value ? '0' : '1'); } catch { /* 仅本会话生效 */ }
      return !value;
    });
  };

  useEffect(() => window.electronAPI.onStorageError?.((data) => {
    setStorageError(data === null ? '' : data?.error || '数据保存失败，请检查磁盘空间和目录权限后重试。');
  }), []);

  // 主进程发来的导航指令（例如浏览页点「立即播放」）
  useEffect(() => {
    if (!window.electronAPI.onNavigate) return undefined;
    return window.electronAPI.onNavigate((data) => {
      if (!data || !data.page) return;
      if (data.payload) setPlayerTarget({ ...data.payload, ts: Date.now() });
      navigate(data.page);
    });
  }, []);

  const navigate = (nextPage, params) => {
    if (nextPage === 'detail' && pageRef.current !== 'detail') setDetailReturnPage(pageRef.current);
    if (nextPage === 'detail' && params && params.seriesId) setDetailSeriesId(String(params.seriesId));
    if (nextPage !== pageRef.current) {
      calendarRequest.current++;
      calendarOpeningRef.current = false;
      setCalendarOpening('');
      pageRef.current = nextPage;
    }
    if (nextPage === 'player' || (nextPage === 'feed' && !floatingPlayer.current)) setPlayerMounted(nextPage === 'player');
    setVisited((pages) => pages.includes(nextPage) ? pages : [...pages, nextPage]);
    setPage(nextPage);
  };

  // 日历页点播：保持原有请求版本保护与 SERIES_NOT_FOUND 兜底，行为不变。
  const openFromCalendar = async ({ seriesId }) => {
    if (pageRef.current !== 'calendar' || calendarOpeningRef.current) return;
    const version = ++calendarRequest.current;
    calendarOpeningRef.current = true;
    setCalendarOpening(seriesId);
    try {
      const payload = { seriesId, resume: true };
      let result = await window.electronAPI.playSeries(payload);
      if (version !== calendarRequest.current) return;
      if (!result?.success && result?.code === 'SERIES_NOT_FOUND') {
        const resolved = await window.electronAPI.searchResolve(seriesId);
        if (version !== calendarRequest.current) return;
        if (!resolved?.success) throw new Error(resolved?.error || '加载剧集失败，请重试');
        result = await window.electronAPI.playSeries(payload);
      }
      if (!result?.success) throw new Error(result?.error || '打开播放失败，请重试');
    } catch (error) {
      if (version === calendarRequest.current) setStorageError(error.message);
    } finally {
      if (version === calendarRequest.current) { calendarOpeningRef.current = false; setCalendarOpening(''); }
    }
  };

  // 页面渲染交给统一路由表（src/routes.jsx），此处不再 switch 硬编码。
  const renderPage = (id) => renderRoute(id, {
    active: page === id,
    page,
    navigate,
    layout,
    episodesOpen,
    setEpisodesOpen,
    actionsHidden,
    borderless,
    playerMounted,
    playerTarget,
    onSeriesSelected: rememberPlayerSeries,
    setFloatingPlayer,
    calendarOpening,
    onCalendarPlay: openFromCalendar,
    searchSeed,
    detailSeriesId,
    onDetailBack: () => navigate(detailReturnPage),
    detailBackLabel: `返回${routeById.get(detailReturnPage)?.label || '发现'}`,
    appInfo,
    t,
  });

  const toggleLayout = async () => {
    if (layoutLock.current) return;
    layoutLock.current = true;
    setLayoutBusy(true);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      const mode = layout === 'portrait' ? 'landscape' : 'portrait';
      const result = await window.electronAPI.setWindowLayout(mode);
      if (!result.success) throw new Error(result.error);
      setLayout(result.mode);
    } catch (error) {
      setStorageError(error.message || '切换失败，请重试。');
    } finally {
      layoutLock.current = false;
      setLayoutBusy(false);
    }
  };

  const isMac = appInfo?.platform === 'darwin' || (!appInfo?.platform && /Mac/.test(navigator.platform));
  const currentPage = MENU.find((item) => item.id === page);
  const currentGroup = getGroupForPage(page);
  const currentTabs = getTabsForGroup(currentGroup);
  const navigateGroup = (group) => {
    const next = group.pages.includes(page) ? page : group.pages[0];
    navigate(next);
  };

  return (
    <>
    <Backdrop />
    <div className={`app-shell ${windowState.maximized ? 'window-maximized' : ''}`}
      style={windowState.maximized && windowState.comp ? { '--titlebar-comp-x': `${windowState.comp.x}px`, '--titlebar-comp-y': `${windowState.comp.y}px` } : undefined}>
      {!isMac && <TitleBar appName={appInfo?.appName || '红果短剧'} onWindowState={handleWindowState} />}
      <div className={`app-layout ${stealthMode ? 'stealth-mode' : ''} ${isMac ? 'platform-mac' : ''} layout-${layout} ${page === 'player' ? 'player-focused' : ''} ${borderless && page === 'player' && layout === 'portrait' ? 'player-borderless' : ''} ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      <aside className={`sidebar ${sidebarCollapsed ? 'collapsed' : ''}`} aria-label={t('nav.main', '主导航')}>
        <div className="sidebar-window-drag" aria-hidden="true" />
        {isMac && <div className="sidebar-brand">
          <div className="logo"><img src={brandIcon} alt="" /></div>
          <div><div className="brand-text">{appInfo?.appName || '红果短剧'}</div><div className="brand-sub">{appInfo?.preview ? '独立体验 · 本机保存' : t('nav.brandSub', '每一集，都值得期待')}</div></div>
        </div>}
        <nav className="sidebar-menu">
          {SIDEBAR_SECTIONS.map(section => <div className="sidebar-section" key={section.section}>
            <div className="sidebar-group-label">{section.section}</div>
            <div className="sidebar-section-items">
              {section.groups.map(item => {
                const group = item;
                const Icon = group.icon;
                const active = currentGroup?.id === group.id;
                const label = t(group.labelKey, group.label);
                return <button lang={locale} key={item.id} className={`sidebar-item ${active ? 'active' : ''}`}
                  data-nav-group={group.id} data-nav-page={group.pages[0]} aria-label={label}
                  title={sidebarCollapsed ? label : undefined}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => navigateGroup(group)}>
                  <Icon size={18} /><span>{label}</span>
                </button>;
              })}
            </div>
          </div>)}
        </nav>
        <div className="sidebar-footer">
          {FOOTER_NAV_GROUPS.map(group => {
            const Icon = group.icon;
            const active = currentGroup?.id === group.id;
            const label = t(group.labelKey, group.label);
            return <button lang={locale} key={group.id} data-nav-group={group.id} data-nav-page={group.pages[0]}
              className={`sidebar-item ${active ? 'active' : ''}`} aria-label={label}
              title={sidebarCollapsed ? label : undefined}
              aria-current={active ? 'page' : undefined} onClick={() => navigateGroup(group)}>
              <Icon size={18} /><span>{label}</span>
            </button>;
          })}
          <button lang={locale} className="sidebar-collapse-btn" onClick={toggleSidebarCollapsed}
            aria-label={sidebarCollapsed ? t('nav.expand', '展开侧栏') : t('nav.collapse', '收起侧栏')} aria-expanded={!sidebarCollapsed}
            title={sidebarCollapsed ? t('nav.expand', '展开侧栏') : t('nav.collapse', '收起侧栏')}>
            <PanelLeftIcon size={15} /><span>{t('nav.collapse', '收起')}</span>
          </button>
          <div className="footer-note"><span>{appInfo?.preview ? '功能预览' : '红果短剧'}</span><span>{appInfo?.version ? `v${appInfo.version.replace(/^(\d+\.\d+)\.0$/, '$1')}` : ''}</span></div>
        </div>
      </aside>
      <div className="main-wrapper">
        <header className="window-toolbar">
          <div className="toolbar-leading">
            <span lang={locale} className="toolbar-location" aria-live="polite" aria-atomic="true">
              {currentGroup ? t(currentGroup.labelKey, currentGroup.label) : currentPage ? t(currentPage.labelKey, currentPage.label) : ''}
            </span>
            {currentTabs.length > 1 && <nav className="page-tabs" aria-label={`${currentGroup?.label || ''}页面`}>
              {currentTabs.map(item => <button type="button" lang={locale} key={item.id} data-page-tab={item.id}
                className={page === item.id ? 'active' : ''} aria-current={page === item.id ? 'page' : undefined}
                onClick={() => navigate(item.id)}>{t(item.labelKey, item.label)}</button>)}
            </nav>}
          </div>
          {page === 'player' && layout === 'portrait' && <PageMenu items={MENU} page={page} onNavigate={navigate} />}
          <button className="toolbar-search" onClick={() => setPaletteOpen(true)} title="全局搜索（Ctrl+K）" aria-label="全局搜索" aria-keyshortcuts="Control+K">
            <Search size={14} /><span lang={locale}>{t('nav.search', '搜索页面、剧集…')}</span><kbd>Ctrl K</kbd>
          </button>
          <div className="toolbar-actions">
            {page === 'player' && <ToolbarMore>
              <button className="btn btn-outline btn-sm" onClick={() => { setEpisodesOpen(false); toggleStealth(true); }} title="小窗置顶播放并在支持的系统上跨虚拟桌面可见；鼠标移开时暂停隐藏，移回继续；Esc 退出">小窗模式</button>
              {layout === 'portrait' && <button className="btn btn-outline btn-sm portrait-episodes-toggle" aria-expanded={episodesOpen}
                aria-controls="player-episode-panel" onClick={() => setEpisodesOpen(open => !open)}>{episodesOpen ? '收起选集' : '选集'}</button>}
              <button className="btn btn-outline btn-sm player-actions-toggle" aria-pressed={actionsHidden || borderless && layout === 'portrait'}
                onClick={() => {
                  if (borderless && layout === 'portrait') { setBorderless(false); setActionsHidden(false); }
                  else setActionsHidden(hidden => !hidden);
                }}>{actionsHidden || borderless && layout === 'portrait' ? '显示按钮' : '隐藏按钮'}</button>
              {layout === 'portrait' && <button className="btn btn-outline btn-sm borderless-toggle" aria-pressed={borderless}
                onClick={() => setBorderless(value => !value)}>{borderless ? '恢复边框' : '去掉边框'}</button>}
              <button className="btn btn-outline btn-sm pin-toggle" aria-pressed={alwaysOnTop} disabled={pinBusy}
                aria-label={alwaysOnTop ? '取消置顶' : '置顶'} title={alwaysOnTop ? '取消置顶' : '置顶'}
                onClick={async () => {
                  setPinBusy(true);
                  try { setAlwaysOnTop(await window.electronAPI.setAlwaysOnTop(!alwaysOnTop)); }
                  catch { setStorageError('置顶切换失败，请重试。'); }
                  finally { setPinBusy(false); }
                }}><svg width="17" height="17" viewBox="0 0 24 24" fill={alwaysOnTop ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 3h8l-1 6 4 4v2H5v-2l4-4-1-6Z" /><path d="M12 15v6" /></svg><span className="toolbar-action-label">{alwaysOnTop ? '取消置顶' : '置顶'}</span></button>
            </ToolbarMore>}
            <button className="btn btn-outline btn-sm layout-toggle" onClick={toggleLayout}
              disabled={layoutBusy} aria-pressed={layout === 'portrait'}
              aria-label={layout === 'portrait' ? '切换横屏版' : '切换竖屏版'}
              title={layout === 'portrait' ? '恢复横屏窗口与布局' : '切换竖屏窗口，放大竖屏视频'}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                {layout === 'portrait' ? <rect x="3" y="6" width="18" height="12" rx="2" /> : <rect x="6" y="3" width="12" height="18" rx="2" />}
              </svg>
              {layoutBusy ? t('nav.switching', '切换中…') : layout === 'portrait' ? t('nav.landscape', '横屏版') : t('nav.portrait', '竖屏版')}
            </button>
          </div>
        </header>
        <nav className="compact-navigation" aria-label="竖屏导航">
          {ALL_NAV_GROUPS.map((group) => {
            const Icon = group.icon;
            const active = currentGroup?.id === group.id;
            const label = t(group.labelKey, group.label);
            return <button lang={locale} key={group.id} data-nav-group={group.id} data-nav-page={group.pages[0]}
              aria-current={active ? 'page' : undefined} onClick={() => navigateGroup(group)} title={label}>
              <Icon size={18} /><span>{label}</span></button>;
          })}
        </nav>
        {!appInfo?.preview && <AppUpdateNotice />}
        {stealthMode && <div className="stealth-toolbar"><span>移开暂停隐藏 · 移回继续</span><button className="btn btn-outline btn-sm" onClick={() => toggleStealth(false)}>退出小窗</button></div>}
        {stealthError && <div className="app-storage-error" role="alert">{stealthError}</div>}
        {storageError && <div className="app-storage-error" role="alert"><span>{storageError}</span><button className="btn btn-outline btn-sm" onClick={() => setStorageError('')}>关闭提示</button></div>}
        {visited.map((id) => <main className="main-content" data-page={id} tabIndex={-1} hidden={page !== id} key={id}>{renderPage(id)}</main>)}
      </div>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)}
        onNavigate={navigate}
        onSearch={(term) => { setSearchSeed(`${term}#${Date.now()}`); navigate('download'); }} />
      </div>
    </div>
    </>
  );
}
