import { useEffect, useState } from 'react';
import { useStore } from '../hooks/use-store.mjs';

const THEME_OPTIONS = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

const QUALITY_OPTIONS = [
  { value: 'auto', label: '自动（由服务端决定）' },
  { value: '1080p', label: '1080P' },
  { value: '720p', label: '720P' },
  { value: '480p', label: '480P' },
  { value: '360p', label: '360P' },
];

function draftFromSettings(settings) {
  return {
    theme: settings?.theme || 'system',
    defaultQuality: settings?.playback?.defaultQuality || 'auto',
    autoNext: settings?.playback?.autoNext !== false,
  };
}

export default function SettingsView({ app }) {
  const settings = useStore(app.settings);
  const [draft, setDraft] = useState(() => draftFromSettings(settings));
  const [message, setMessage] = useState(null);

  useEffect(() => {
    setDraft(draftFromSettings(settings));
  }, [settings]);

  function handleSubmit(event) {
    event.preventDefault();
    const result = app.settings.applyPatch({
      theme: draft.theme,
      playback: { defaultQuality: draft.defaultQuality, autoNext: Boolean(draft.autoNext) },
    });
    if (result && result.ok) setMessage({ tone: 'ok', text: '已保存到本机浏览器（未上传云端）。' });
    else setMessage({ tone: 'error', text: (result && result.error && result.error.message) || '保存失败，请稍后重试' });
  }

  function handleReset() {
    const result = app.settings.reset();
    if (result && result.ok) {
      setDraft(draftFromSettings(result.settings));
      setMessage({ tone: 'ok', text: '已恢复默认设置并保存到本机浏览器。' });
    } else {
      setMessage({ tone: 'error', text: (result && result.error && result.error.message) || '恢复默认失败，请稍后重试' });
    }
  }

  const storageOk = typeof window !== 'undefined' && (() => {
    try {
      const probe = '__hongguo_web_probe__';
      window.localStorage.setItem(probe, '1');
      window.localStorage.removeItem(probe);
      return true;
    } catch {
      return false;
    }
  })();

  return (
    <div className="page page-settings">
      <header className="page-head">
        <h1>设置</h1>
        <p className="page-lead">外观与播放偏好保存在本机浏览器，只包含可同步白名单内的字段；云同步尚未启用。</p>
      </header>

      {!storageOk ? (
        <p className="notice notice-warn" role="status">
          当前浏览器禁用了本机存储（可能处于隐私模式），设置与进度只在本次会话内有效。
        </p>
      ) : null}

      <form className="settings-form" onSubmit={handleSubmit}>
        <section className="form-card" aria-labelledby="settings-appearance">
          <h2 id="settings-appearance">外观</h2>
          <div className="field">
            <span className="field-label" id="theme-label">
              主题
            </span>
            <div className="segmented" role="radiogroup" aria-labelledby="theme-label">
              {THEME_OPTIONS.map((option) => (
                <label className="radio-chip" key={option.value}>
                  <input
                    type="radio"
                    name="theme"
                    value={option.value}
                    checked={draft.theme === option.value}
                    onChange={(event) => setDraft((prev) => ({ ...prev, theme: event.target.value }))}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
            <p className="field-hint">「跟随系统」会根据系统的浅色/深色偏好自动切换（监听 prefers-color-scheme）。</p>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="settings-locale">
              语言
            </label>
            <select id="settings-locale" className="select" value={settings.locale || 'zh-CN'} disabled>
              <option value="zh-CN">简体中文（zh-CN）</option>
            </select>
            <p className="field-hint">当前版本仅提供简体中文界面。</p>
          </div>
        </section>

        <section className="form-card" aria-labelledby="settings-playback">
          <h2 id="settings-playback">播放</h2>

          <div className="field">
            <label className="field-label" htmlFor="settings-quality">
              默认清晰度
            </label>
            <select
              id="settings-quality"
              className="select"
              value={draft.defaultQuality}
              onChange={(event) => setDraft((prev) => ({ ...prev, defaultQuality: event.target.value }))}
            >
              {QUALITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="field-hint">进入播放页时作为 quality 参数请求服务端；服务端不支持所选清晰度时会返回 QUALITY_UNAVAILABLE 错误。</p>
          </div>

          <label className="checkbox-row" htmlFor="settings-autonext">
            <input
              id="settings-autonext"
              type="checkbox"
              checked={Boolean(draft.autoNext)}
              onChange={(event) => setDraft((prev) => ({ ...prev, autoNext: event.target.checked }))}
            />
            <span>自动连播：当前集播完后自动切到下一集（按集号顺序）</span>
          </label>
        </section>

        <div className="form-actions">
          <button type="submit" className="btn btn-primary">
            保存设置
          </button>
          <button type="button" className="btn" onClick={handleReset}>
            恢复默认值
          </button>
        </div>

        <p className={`inline-status${message && message.tone === 'error' ? ' is-error' : ''}`} role="status" aria-live="polite">
          {message ? message.text : ''}
        </p>
      </form>

      <p className="page-footnote">
        说明：代理、下载目录、窗口位置等「设备本地」设置在网页版不适用，也不会被保存或同步；设置与资料库目前只存在本机浏览器（localStorage，前缀 hongguo.web.v1.）。
      </p>
    </div>
  );
}
