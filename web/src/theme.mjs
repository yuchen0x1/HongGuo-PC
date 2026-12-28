// 主题解析与应用：<html data-theme="light|dark"> 由设置（system/light/dark）与系统偏好共同决定。
// resolveTheme 为纯函数；applyDocumentTheme 只在浏览器调用。

export function resolveTheme(preference, prefersDark) {
  if (preference === 'dark' || preference === 'light') return preference;
  return prefersDark ? 'dark' : 'light';
}

export const THEME_COLORS = Object.freeze({ light: '#faf9f7', dark: '#0a0c11' });

export function applyDocumentTheme(theme) {
  if (typeof document === 'undefined') return;
  const resolved = theme === 'dark' ? 'dark' : 'light';
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[resolved]);
}

export function prefersDarkScheme() {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}
