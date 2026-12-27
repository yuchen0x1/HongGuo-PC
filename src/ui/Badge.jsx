import React from 'react';
import './ui.css';

const TONES = new Set(['neutral', 'accent', 'success', 'danger', 'warning']);

// 状态徽标：仅视觉语义，文本由调用方提供，不编造状态。
export default function Badge({ tone = 'neutral', children, className = '' }) {
  const safeTone = TONES.has(tone) ? tone : 'neutral';
  return <span className={['mc-badge', `mc-badge--${safeTone}`, className].filter(Boolean).join(' ')}>{children}</span>;
}
