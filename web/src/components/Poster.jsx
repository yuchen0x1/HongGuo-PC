import { useEffect, useState } from 'react';
import { seriesHref } from '../router.mjs';
import { isSafeImageUrl } from '../platform/web/url-safety.mjs';

/**
 * 3:4 海报卡：封面仅允许 https/http 或同源相对路径；加载失败时回退品牌渐变占位。
 * link=false 时渲染为静态容器（用于详情页避免自链接）。
 */
export default function Poster({ series, showTitle = true, link = true }) {
  const [failed, setFailed] = useState(false);
  const title = (series && typeof series.title === 'string' && series.title.trim()) || '未命名短剧';
  const rawCover = series && typeof series.coverUrl === 'string' ? series.coverUrl.trim() : '';
  const showImage = !failed && isSafeImageUrl(rawCover);

  useEffect(() => {
    setFailed(false);
  }, [rawCover]);

  const art = (
    <div className="poster-art" data-fallback={showImage ? undefined : 'true'}>
      {showImage ? (
        <img src={rawCover} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        <span className="poster-placeholder" aria-hidden="true">
          {title.slice(0, 1)}
        </span>
      )}
    </div>
  );

  const body = (
    <>
      {art}
      {showTitle ? <span className="poster-title">{title}</span> : null}
    </>
  );

  if (!link) {
    return (
      <div className="poster-card poster-static">
        {body}
      </div>
    );
  }

  const seriesId = series && series.seriesId;
  if (!seriesId) {
    return <div className="poster-card poster-static">{body}</div>;
  }

  return (
    <a className="poster-card" href={seriesHref(seriesId)} title={title}>
      {body}
    </a>
  );
}
