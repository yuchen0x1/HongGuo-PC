// URL 安全判定（纯函数，不依赖 DOM / Node 全局）。
// 海报与播放地址只允许 http(s) 绝对地址或同源根相对路径；拒绝 javascript:、data:、协议相对地址等。

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function isSafeHttpUrl(url) {
  if (typeof url !== 'string') return false;
  const value = url.trim();
  if (!value || CONTROL_CHARS.test(value)) return false;
  if (/^https?:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  }
  return false;
}

export function isSafeImageUrl(url) {
  if (typeof url !== 'string') return false;
  const value = url.trim();
  if (!value || CONTROL_CHARS.test(value)) return false;
  if (isSafeHttpUrl(value)) return true;
  // 只接受以单个 `/` 开头的同源根相对路径（排除 `//evil.example` 协议相对地址）
  return value.startsWith('/') && !value.startsWith('//');
}

export function isSafeMediaUrl(url) {
  if (typeof url !== 'string') return false;
  const value = url.trim();
  if (!value || CONTROL_CHARS.test(value)) return false;
  if (isSafeHttpUrl(value)) return true;
  return value.startsWith('/') && !value.startsWith('//');
}
