import React from 'react';
import './ui.css';

// 空状态：标题 + 说明 + 可选恢复动作；不渲染虚假内容。
export default function EmptyState({ title, description = '', action = null, className = '' }) {
  if (!title) throw new Error('EmptyState 需要 title');
  return (
    <div className={['mc-empty', className].filter(Boolean).join(' ')} role="status">
      <p className="mc-empty__title">{title}</p>
      {description && <p className="mc-empty__desc">{description}</p>}
      {action && <div className="mc-empty__action">{action}</div>}
    </div>
  );
}
