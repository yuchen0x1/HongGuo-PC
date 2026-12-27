// 键盘与 roving focus 纯函数，供 SegmentedControl 等组件复用（可独立单测）。
export function nextEnabledIndex(current, key, count) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  const base = Number.isInteger(current) && current >= 0 && current < count ? current : 0;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (base + 1) % count;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (base - 1 + count) % count;
  return base;
}

export function clampPercent(value, max = 100) {
  const ceiling = Number.isFinite(max) && max > 0 ? max : 100;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.min(ceiling, numeric));
}
