import React from 'react';
import './ui.css';

// 仅图标按钮：必须提供 aria-label；label 同时用于原生提示。
export default function IconButton({
  label,
  icon,
  variant = 'ghost',
  size = 'md',
  className = '',
  disabled = false,
  type = 'button',
  ...rest
}) {
  if (!label) throw new Error('IconButton 需要可访问的 aria-label');
  return (
    <button
      type={type}
      className={['mc-icon-btn', `mc-icon-btn--${variant}`, `mc-icon-btn--${size}`, className].filter(Boolean).join(' ')}
      aria-label={label}
      title={label}
      disabled={disabled}
      {...rest}
    >
      <span aria-hidden="true">{icon}</span>
    </button>
  );
}
