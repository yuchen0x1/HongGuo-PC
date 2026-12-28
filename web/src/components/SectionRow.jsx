import Poster from './Poster.jsx';

// 首页横向内容架：横向滚动 + scroll-snap；触屏滑动与键盘 Tab 均可访问。
export default function SectionRow({ section }) {
  const headingId = `shelf-${section.id || section.title || 'items'}`.replace(/[^a-zA-Z0-9_-]/g, '-');
  return (
    <section className="shelf" aria-labelledby={headingId}>
      <div className="section-head">
        <h2 id={headingId}>{section.title || '推荐内容'}</h2>
        <span className="muted">{section.items.length} 部</span>
      </div>
      <ul className="shelf-track">
        {section.items.map((series) => (
          <li className="shelf-item" key={series.seriesId}>
            <Poster series={series} />
          </li>
        ))}
      </ul>
    </section>
  );
}
