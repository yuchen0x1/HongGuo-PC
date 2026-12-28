// 内联 SVG 图标（不依赖图标库/外链资源；aria-hidden，由按钮或链接提供可读名称）。
const ICONS = {
  home: (
    <>
      <path d="M3.5 10.8 12 3.6l8.5 7.2" />
      <path d="M5.5 9.5V20h13V9.5" />
      <path d="M9.8 20v-5.4h4.4V20" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.6" />
      <path d="m15.8 15.8 4.2 4.2" />
    </>
  ),
  library: (
    <>
      <path d="M6.2 3.8h11.6v16.4L12 16.6l-5.8 3.6z" />
      <path d="M9.6 8.2h4.8" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h9" />
      <path d="M17 7h3" />
      <circle cx="15" cy="7" r="2.2" />
      <path d="M4 12h3" />
      <path d="M11 12h9" />
      <circle cx="9" cy="12" r="2.2" />
      <path d="M4 17h11" />
      <path d="M19 17h1" />
      <circle cx="17" cy="17" r="2.2" />
    </>
  ),
  play: (
    <path d="M8 5.6v12.8L19 12z" fill="currentColor" stroke="currentColor" strokeWidth="1.2" />
  ),
  prev: <path d="m14.5 5.5-6.5 6.5 6.5 6.5" />,
  next: <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />,
  info: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 11v5.4" />
      <path d="M12 7.7h.01" />
    </>
  ),
  refresh: (
    <>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
      <path d="M19.5 4.5v4.2h-4.2" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.4" />
      <path d="M12 7.4V12l3.2 1.9" />
    </>
  ),
  bookmark: <path d="M7 4h10v16l-5-3.4L7 20z" />,
  about: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 8.2h.01" />
      <path d="M11.2 11.6h1.6V16h-1.6z" fill="currentColor" stroke="none" />
    </>
  ),
};

export default function Icon({ name, size = 20 }) {
  const content = ICONS[name];
  if (!content) return null;
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {content}
    </svg>
  );
}
