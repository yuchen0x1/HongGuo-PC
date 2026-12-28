import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { createWebApp } from './app.mjs';
import { applyDocumentTheme, prefersDarkScheme, resolveTheme } from './theme.mjs';
import './styles.css';

const app = createWebApp();

// 首帧前先应用主题，避免浅色闪屏
applyDocumentTheme(resolveTheme(app.settings.getSnapshot().theme, prefersDarkScheme()));

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(<App app={app} />);
}

// PWA：仅在生产构建注册 Service Worker；开发模式不注册，避免缓存开发资源
if (import.meta.env.PROD && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((error) => {
      // 只输出简短原因，不输出可能带参数的地址
      console.warn('[hongguo-web] Service Worker 注册失败：', error && error.message ? error.message : 'unknown');
    });
  });
}
