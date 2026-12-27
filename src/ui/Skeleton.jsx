import React from 'react';
import './ui.css';

const VARIANTS = new Set(['text', 'poster', 'block', 'circle']);

// 加载占位：纯装饰，对辅助技术隐藏；尺寸由 variant 或显式宽高决定。
export default function Skeleton({ variant = 'text', width, height, className = '' }) {
  const safe = VARIANTS.has(variant) ? variant : 'text';
  const style = {};
  if (width != null) style.width = typeof width === 'number' ? `${width}px` : width;
  if (height != null) style.height = typeof height === 'number' ? `${height}px` : height;
  return <span aria-hidden="true" className={['mc-skeleton', `mc-skeleton--${safe}`, className].filter(Boolean).join(' ')} style={Object.keys(style).length ? style : undefined} />;
}
