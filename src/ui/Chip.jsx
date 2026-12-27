import React from 'react';
import './ui.css';

// 标签：可点击筛选时暴露 aria-pressed；仅作展示时渲染为 span，避免禁用态降透明度。
export default function Chip({ selected = false, onClick, disabled = false, children, className = '', ...rest }) {
  const interactive = typeof onClick === 'function';
  const classes = ['mc-chip', selected ? 'is-selected' : '', className].filter(Boolean).join(' ');
  if (!interactive) return <span className={classes}>{children}</span>;
  return (
    <button
      type="button"
      className={classes}
      aria-pressed={selected ? 'true' : 'false'}
      disabled={disabled}
      onClick={onClick}
      {...rest}
    >
      {children}
    </button>
  );
}
