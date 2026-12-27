import React from 'react';
import './ui.css';

// 搜索输入：可见或隐藏标签 + 原生清除按钮；清空由组件内按钮触发。
export default function SearchField({
  label,
  hideLabel = false,
  value = '',
  onChange,
  onClear,
  placeholder = '',
  className = '',
  id,
  disabled = false,
  readOnly = false,
  inputClassName = '',
  ...inputProps
}) {
  if (!label) throw new Error('SearchField 需要可访问的 label');
  const reactId = React.useId();
  const inputId = id || `${reactId}-search`;
  const clear = () => {
    if (disabled || readOnly) return;
    if (typeof onClear === 'function') onClear();
    else onChange?.('');
  };
  return (
    <div className={['mc-search', className].filter(Boolean).join(' ')} role="search">
      <label htmlFor={inputId} className={hideLabel ? 'mc-search__label mc-search__label--hidden' : 'mc-search__label'}>{label}</label>
      <div className="mc-search__control">
        <input
          {...inputProps}
          id={inputId}
          className={['mc-search__input', inputClassName].filter(Boolean).join(' ')}
          type="search"
          disabled={disabled}
          readOnly={readOnly}
          value={value}
          placeholder={placeholder}
          onChange={event => onChange?.(event.target.value)}
        />
        {value !== '' && (
          <button type="button" className="mc-search__clear" aria-label="清空搜索" disabled={disabled || readOnly} onClick={clear}>×</button>
        )}
      </div>
    </div>
  );
}
