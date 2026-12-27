import React from 'react';
import { nextEnabledIndex } from './a11y.js';
import './ui.css';

// 分段选择器：tablist + roving focus（方向键 / Home / End），选中项使用 aria-selected。
const NAV_KEYS = new Set(['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End']);

export default function SegmentedControl({ label, options = [], value, onChange, className = '' }) {
  const list = Array.isArray(options) ? options.filter(option => option && option.id != null) : [];
  if (!label) throw new Error('SegmentedControl 需要可访问的 aria-label');
  const refs = React.useRef([]);
  const selectedIndex = Math.max(0, list.findIndex(option => option.id === value));
  const focusAt = (index) => {
    const target = refs.current[index];
    if (target && typeof target.focus === 'function') target.focus();
  };
  const onKeyDown = (event) => {
    if (!NAV_KEYS.has(event.key)) return;
    const next = nextEnabledIndex(selectedIndex, event.key, list.length);
    if (next < 0 || next === selectedIndex) return;
    event.preventDefault();
    if (list[next] && list[next].disabled === true) return;
    focusAt(next);
    if (list[next] && list[next].id !== value) onChange?.(list[next].id);
  };
  return (
    <div role="tablist" aria-label={label} className={['mc-segmented', className].filter(Boolean).join(' ')}>
      {list.map((option, index) => (
        <button
          key={String(option.id)}
          type="button"
          role="tab"
          ref={node => { refs.current[index] = node; }}
          className="mc-segmented__item"
          aria-selected={option.id === value ? 'true' : 'false'}
          tabIndex={option.id === value ? 0 : -1}
          disabled={option.disabled === true}
          onClick={() => { if (option.disabled !== true && option.id !== value) onChange?.(option.id); }}
          onKeyDown={onKeyDown}
        >
          {option.label ?? String(option.id)}
        </button>
      ))}
    </div>
  );
}
