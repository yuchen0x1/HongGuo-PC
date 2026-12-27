import React from 'react';
import './ui.css';

// 基础按钮：5 种变体 × 3 种尺寸。loading 时保持可访问的忙碌状态并阻止重复提交。
export default function Button({
  variant = 'secondary',
  size = 'md',
  block = false,
  loading = false,
  icon = null,
  children,
  className = '',
  disabled = false,
  type = 'button',
  ...rest
}) {
  const classes = [
    'mc-btn',
    `mc-btn--${variant}`,
    `mc-btn--${size}`,
    block ? 'mc-btn--block' : '',
    loading ? 'is-loading' : '',
    className,
  ].filter(Boolean).join(' ');
  return (
    <button
      type={type}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading ? 'true' : undefined}
      {...rest}
    >
      {loading ? <span className="mc-btn__spinner" aria-hidden="true" /> : icon}
      {children != null && <span className="mc-btn__label">{children}</span>}
    </button>
  );
}
