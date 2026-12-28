// 通用加载 / 错误 / 空态 / 骨架屏组件（无内联样式，全部走 CSS 类）。

export function LoadingState({ label = '正在加载…' }) {
  return (
    <div className="state-panel state-loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function ErrorState({ error, onRetry, title = '加载失败' }) {
  const message = error && typeof error.message === 'string' && error.message ? error.message : '操作失败，请稍后重试';
  const code = error && typeof error.code === 'string' ? error.code : '';
  const retryable = Boolean(error && error.retryable);
  return (
    <div className="state-panel state-error" role="alert">
      <h2>{title}</h2>
      <p>{message}</p>
      {code ? (
        <p className="state-code">
          错误码：{code}
          {retryable ? ' · 可重试' : ''}
        </p>
      ) : null}
      {onRetry ? (
        <button type="button" className="btn btn-primary" onClick={onRetry}>
          重试
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({ title, description, actionLabel, actionHref, children }) {
  return (
    <div className="state-panel state-empty">
      <h2>{title}</h2>
      {description ? <p>{description}</p> : null}
      {actionLabel && actionHref ? (
        <a className="btn btn-primary" href={actionHref}>
          {actionLabel}
        </a>
      ) : null}
      {children}
    </div>
  );
}

export function Notice({ tone = 'info', children }) {
  const className = tone === 'warn' ? 'notice notice-warn' : tone === 'ok' ? 'notice notice-ok' : 'notice';
  return <p className={className}>{children}</p>;
}

export function SkeletonGrid({ count = 8, label = '正在加载…' }) {
  const items = Array.from({ length: count }, (_, index) => index);
  return (
    <div className="skeleton-wrap" role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      <ul className="poster-grid" aria-hidden="true">
        {items.map((index) => (
          <li key={index} className="skeleton-card">
            <div className="skeleton poster-skeleton" />
            <div className="skeleton line-skeleton" />
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SkeletonShelf({ count = 6, label = '正在加载内容架…' }) {
  const items = Array.from({ length: count }, (_, index) => index);
  return (
    <div className="skeleton-wrap" role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      <div className="shelf-track" aria-hidden="true">
        {items.map((index) => (
          <div className="shelf-item skeleton-card" key={index}>
            <div className="skeleton poster-skeleton" />
            <div className="skeleton line-skeleton" />
          </div>
        ))}
      </div>
    </div>
  );
}
