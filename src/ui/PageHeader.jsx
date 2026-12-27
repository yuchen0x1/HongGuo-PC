import React from 'react';
import './ui.css';

// 页面标题区：单一 h1 + 说明 + 右侧操作区。
export default function PageHeader({ title, titleId, description = '', actions = null, className = '' }) {
  if (!title) throw new Error('PageHeader 需要 title');
  return (
    <header className={['mc-page-header', className].filter(Boolean).join(' ')}>
      <div className="mc-page-header__text">
        <h1 id={titleId} className="mc-page-header__title">{title}</h1>
        {description && <p className="mc-page-header__desc">{description}</p>}
      </div>
      {actions && <div className="mc-page-header__actions">{actions}</div>}
    </header>
  );
}
