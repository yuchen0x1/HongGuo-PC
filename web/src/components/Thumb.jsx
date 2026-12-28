import { useEffect, useState } from 'react';
import { isSafeImageUrl } from '../platform/web/url-safety.mjs';

// 列表用的小封面图：安全 URL 校验 + 加载失败回退首字占位；无内联样式。
export default function Thumb({ coverUrl, title, href }) {
  const [failed, setFailed] = useState(false);
  const raw = typeof coverUrl === 'string' ? coverUrl.trim() : '';
  const showImage = !failed && isSafeImageUrl(raw);
  const label = (typeof title === 'string' && title.trim()) || '短剧';

  useEffect(() => {
    setFailed(false);
  }, [raw]);

  const content = showImage ? (
    <img src={raw} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
  ) : (
    <span aria-hidden="true">{label.slice(0, 1)}</span>
  );

  if (href) {
    return (
      <a className="list-thumb" href={href} aria-label={label}>
        {content}
      </a>
    );
  }
  return <div className="list-thumb">{content}</div>;
}
