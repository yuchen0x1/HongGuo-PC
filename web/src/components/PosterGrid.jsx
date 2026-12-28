import Poster from './Poster.jsx';

export default function PosterGrid({ items, ariaLabel }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <ul className="poster-grid" aria-label={ariaLabel}>
      {items.map((series) => (
        <li key={series.seriesId}>
          <Poster series={series} />
        </li>
      ))}
    </ul>
  );
}
