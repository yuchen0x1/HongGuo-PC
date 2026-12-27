import React from 'react';
import './ui.css';

// 区块标题：h2 + 可选数量 + 右侧动作。
export default function SectionHeader({ title, titleId, description = '', count = null, action = null, className = '' }) {
  if (!title) throw new Error('SectionHeader 需要 title');
  return (
    <div className={['mc-section-header', className].filter(Boolean).join(' ')}>
      <div className="mc-section-header__heading">
        <div className="mc-section-header__title-row">
          <h2 id={titleId} className="mc-section-header__title">{title}</h2>
          {count != null && <span className="mc-section-header__count">{count}</span>}
        </div>
        {description && <p className="mc-section-header__desc">{description}</p>}
      </div>
      {action && <div className="mc-section-header__action">{action}</div>}
    </div>
  );
}
