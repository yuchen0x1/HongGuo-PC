import { useMemo } from 'react';
import { CORE_PROTOCOL_VERSION, PRODUCT_VERSION, SYNC_PROTOCOL_VERSION } from '../../../src/core/version.mjs';
import { detectBrowserCapabilities } from '../platform/web/capabilities.mjs';
import { useResource } from '../hooks/use-resource.mjs';
import { useStore } from '../hooks/use-store.mjs';
import Icon from '../components/Icon.jsx';

function yesNo(value) {
  return value ? '支持' : '不支持';
}

function availableLabel(value) {
  return value ? '可用' : '不可用';
}

export default function AboutView({ app }) {
  const settings = useStore(app.settings);
  const capabilities = useMemo(() => detectBrowserCapabilities(), []);
  const healthRes = useResource(({ signal }) => app.services.health({ signal }), []);
  const health = healthRes.status === 'ok' ? healthRes.data : null;
  const mode = import.meta.env && import.meta.env.MODE ? import.meta.env.MODE : 'unknown';

  return (
    <div className="page page-about">
      <header className="page-head">
        <h1>关于网页版</h1>
        <p className="page-lead">红果短剧的浏览器端（PWA）实现：只调用同源 /api 接口与浏览器原生能力，不包含 Electron / Node 代码。</p>
      </header>

      <div className="about-grid">
        <section className="card" aria-labelledby="about-product">
          <h2 id="about-product">产品信息</h2>
          <dl className="kv">
            <dt>产品</dt>
            <dd>红果短剧 · 网页版 / PWA</dd>
            <dt>产品版本</dt>
            <dd>{PRODUCT_VERSION}</dd>
            <dt>核心协议版本</dt>
            <dd>{CORE_PROTOCOL_VERSION}</dd>
            <dt>同步协议版本</dt>
            <dd>{SYNC_PROTOCOL_VERSION}（客户端未启用同步）</dd>
            <dt>构建模式</dt>
            <dd>{mode}</dd>
            <dt>当前主题偏好</dt>
            <dd>{settings.theme}</dd>
            <dt>服务端地址</dt>
            <dd>同源 /api（开发模式下由 Vite 代理到本地服务）</dd>
          </dl>
        </section>

        <section className="card" aria-labelledby="about-server">
          <h2 id="about-server">服务端状态</h2>
          {healthRes.status === 'loading' || healthRes.status === 'idle' ? <p className="muted">正在检查 /api/health…</p> : null}
          {healthRes.status === 'error' ? (
            <>
              <p className="notice notice-warn">服务端未连接：{healthRes.error?.message || '无法访问 /api/health'}</p>
              <div>
                <button type="button" className="btn btn-sm" onClick={healthRes.reload}>
                  重新检查
                </button>
              </div>
            </>
          ) : null}
          {health ? (
            <>
              <dl className="kv">
                <dt>状态</dt>
                <dd>{health.status === 'ok' ? '运行正常' : health.status}</dd>
                <dt>服务名</dt>
                <dd>{health.name || '未知'}</dd>
                <dt>服务端版本</dt>
                <dd>{health.version || '未知'}</dd>
                <dt>核心协议</dt>
                <dd>{health.protocol.core || '未知'}</dd>
                <dt>同步协议</dt>
                <dd>{health.protocol.sync || '未知'}</dd>
              </dl>
              <p className="field-hint">
                服务端能力：搜索 {yesNo(health.capabilities.search)} · 内容架 {yesNo(health.capabilities.catalog)} · 播放 {yesNo(health.capabilities.playback)} ·
                云同步 {yesNo(health.capabilities.sync)} · 服务端下载 {yesNo(health.capabilities.serverDownloads)}
              </p>
            </>
          ) : null}
        </section>

        <section className="card" aria-labelledby="about-browser">
          <h2 id="about-browser">浏览器能力（本机实测）</h2>
          <ul className="cap-list">
            <li>
              <span>原生 HLS 播放（application/vnd.apple.mpegurl）</span>
              <span className={`pill ${capabilities.nativeHls ? 'pill-ok' : 'pill-muted'}`}>{yesNo(capabilities.nativeHls)}</span>
            </li>
            <li>
              <span>MP4 播放（video/mp4）</span>
              <span className={`pill ${capabilities.mp4 ? 'pill-ok' : 'pill-muted'}`}>{yesNo(capabilities.mp4)}</span>
            </li>
            <li>
              <span>MediaSource（MSE）</span>
              <span className={`pill ${capabilities.mediaSource ? 'pill-ok' : 'pill-muted'}`}>{availableLabel(capabilities.mediaSource)}</span>
            </li>
            <li>
              <span>Service Worker（PWA 离线壳）</span>
              <span className={`pill ${capabilities.serviceWorker ? 'pill-ok' : 'pill-muted'}`}>{yesNo(capabilities.serviceWorker)}</span>
            </li>
            <li>
              <span>localStorage（本机收藏/进度/设置）</span>
              <span className={`pill ${capabilities.localStorage ? 'pill-ok' : 'pill-muted'}`}>{availableLabel(capabilities.localStorage)}</span>
            </li>
            <li>
              <span>通知 API</span>
              <span className={`pill ${capabilities.notification ? 'pill-ok' : 'pill-muted'}`}>{yesNo(capabilities.notification)}</span>
            </li>
          </ul>
          <p className="field-hint">以上为当前浏览器的能力探测结果，不同浏览器/设备可能存在差异；本版本仅使用其中一部分能力。</p>
        </section>

        <section className="card" aria-labelledby="about-limits">
          <h2 id="about-limits">未实现与限制（如实说明）</h2>
          <ul className="limits">
            <li>浏览器版不提供本地下载、转码、合并或 NAS 下载；这些能力仍属于桌面版 / 后续服务端能力。</li>
            <li>云同步（HongGuo Sync）尚未在网页版启用：收藏、追剧、观看历史、播放进度与设置仅保存在本机浏览器 localStorage，清除站点数据会丢失，也不会跨设备同步。</li>
            <li>视频播放完全依赖浏览器原生 &lt;video&gt;：MP4（H.264/AAC）通常可直接播放；HLS 仅在支持原生 HLS 的浏览器（如 Safari / iOS）可直接播放。</li>
            <li>本版本未内置 MSE/HLS 播放器（无第三方 HLS 解析库依赖），不支持的浏览器遇到 HLS 源会显示明确中文提示，而不会静默失败或把不支持的地址交给播放器。</li>
            <li>服务端标记为 other 的播放源（如加密或专有格式）不支持在浏览器播放。</li>
            <li>内容架与搜索依赖服务端 /api 及其上游内容源；上游不可用时搜索会返回错误，内容架可能为空。</li>
            <li>PWA 仅缓存应用外壳与静态资源（assets、图标、manifest），不缓存 /api 响应；离线时无法搜索和获取播放地址。</li>
            <li>网页版当前处于 Wave 1 实现阶段：已完成离线单元测试与静态构建检查，但尚未在真实手机/桌面浏览器的完整矩阵上做人工验收。</li>
          </ul>
        </section>

        <section className="card" aria-labelledby="about-pwa">
          <h2 id="about-pwa">PWA 与隐私</h2>
          <ul className="limits">
            <li>生产构建注册 Service Worker（./sw.js），只处理同源 GET 请求；/api/ 请求、非 GET 请求和跨域请求一律不缓存。</li>
            <li>播放地址（可能带有签名查询串）只用于 &lt;video&gt; 播放，不写入日志、不写入本地存储，也不会出现在错误提示中。</li>
            <li>不保存账号凭据、Cookie 或代理密码；网页版本不提供代理设置。</li>
          </ul>
        </section>
      </div>

      <div className="section">
        <a className="btn btn-ghost" href="#/">
          <Icon name="prev" size={16} />
          返回首页
        </a>
      </div>
    </div>
  );
}
