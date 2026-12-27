import React from 'react';
import { clampPercent } from './a11y.js';
import './ui.css';

// 进度条：把 0–100 之外的值夹紧，并暴露有界 aria-valuenow / aria-valuetext。
export default function ProgressBar({ value = 0, label, tone = 'accent', showValue = false, className = '' }) {
  if (!label) throw new Error('ProgressBar 需要可访问的 label');
  const percent = Math.round(clampPercent(value, 100));
  return (
    <div className={['mc-progress', className].filter(Boolean).join(' ')}>
      <div
        className="mc-progress__track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
      >
        <div className={['mc-progress__fill', tone === 'success' ? 'mc-progress__fill--success' : ''].filter(Boolean).join(' ')}
          style={{ width: `${percent}%` }} />
      </div>
      {showValue && (
        <div className="mc-progress__meta"><span>{label}</span><span>{percent}%</span></div>
      )}
    </div>
  );
}
