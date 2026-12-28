import { useEffect, useId, useState } from 'react';
import { searchHref } from '../router.mjs';

// 搜索框：提交后跳转 `#/search?q=...`（保留页面内 hash 路由，不整页刷新）。
export default function SearchBox({ initialValue = '', autoFocus = false, size = 'md', placeholder = '搜索短剧、题材或关键词' }) {
  const [value, setValue] = useState(initialValue || '');
  const inputId = useId();

  useEffect(() => {
    setValue(initialValue || '');
  }, [initialValue]);

  function handleSubmit(event) {
    event.preventDefault();
    const target = searchHref(value);
    if (window.location.hash === target) {
      // 相同 hash 不会触发 hashchange；手动派发一次以便视图刷新。
      try {
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      } catch {
        window.dispatchEvent(new Event('hashchange'));
      }
    } else {
      window.location.hash = target;
    }
  }

  return (
    <form className={`search-box search-box-${size}`} role="search" onSubmit={handleSubmit}>
      <label className="sr-only" htmlFor={inputId}>
        搜索关键词
      </label>
      <input
        id={inputId}
        className="search-input"
        type="search"
        name="q"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        enterKeyHint="search"
        autoFocus={autoFocus}
      />
      <button type="submit" className="btn btn-primary search-submit">
        搜索
      </button>
    </form>
  );
}
