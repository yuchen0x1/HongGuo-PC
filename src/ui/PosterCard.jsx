import React from 'react';
import './ui.css';

// 3:4 短剧海报卡片：传 onClick 时为按钮（可聚焦、可键盘触发），否则为静态卡片。
// 封面缺失时显示占位而不是伪造图片；标题与元信息始终可见。
export default function PosterCard({ title, cover = '', meta = '', badge = null, onClick, disabled = false, loading = false, className = '', ...rest }) {
  if (!title) throw new Error('PosterCard 需要 title');
  const [failedCover, setFailedCover] = React.useState(null);
  React.useEffect(() => { setFailedCover(null); }, [cover]);
  const interactive = typeof onClick === 'function';
  const classes = ['mc-poster-card', loading ? 'is-loading' : '', className].filter(Boolean).join(' ');
  const body = (
    <>
      <div className="mc-poster-card__art">
        {cover && cover !== failedCover
          ? <img key={cover} className="mc-poster-card__img" src={cover} alt="" loading="lazy" draggable="false"
              onError={() => setFailedCover(cover)} />
          : <span className="mc-poster-card__placeholder">暂无封面</span>}
        {badge && <span className="mc-poster-card__badge">{badge}</span>}
        {loading && <span className="mc-poster-card__loading" aria-hidden="true"><span className="mc-btn__spinner" /></span>}
      </div>
      <p className="mc-poster-card__title">{title}</p>
      {meta && <p className="mc-poster-card__meta">{meta}</p>}
    </>
  );
  if (!interactive) return <div {...rest} className={classes} aria-busy={loading ? 'true' : undefined}>{body}</div>;
  return <button {...rest} type="button" className={classes} onClick={onClick} disabled={disabled || loading}
    aria-busy={loading ? 'true' : undefined} aria-label={rest['aria-label'] || (meta ? `${title}，${meta}` : title)}>{body}</button>;
}
