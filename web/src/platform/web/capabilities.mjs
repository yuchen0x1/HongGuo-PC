// 浏览器能力探测（可注入 document/navigator/window 以便 Node 单测；默认读全局对象，缺失时安全返回 false）。

function canPlay(video, type) {
  try {
    return Boolean(video && typeof video.canPlayType === 'function' && video.canPlayType(type));
  } catch {
    return false;
  }
}

export function detectBrowserCapabilities({ doc, nav, win } = {}) {
  const documentRef = doc !== undefined ? doc : globalThis.document;
  const navigatorRef = nav !== undefined ? nav : globalThis.navigator;
  const windowRef = win !== undefined ? win : globalThis.window;

  let video = null;
  try {
    video = documentRef && typeof documentRef.createElement === 'function' ? documentRef.createElement('video') : null;
  } catch {
    video = null;
  }

  let localStorageAvailable = false;
  try {
    const storage = (windowRef && windowRef.localStorage) || globalThis.localStorage;
    if (storage && typeof storage.setItem === 'function' && typeof storage.removeItem === 'function') {
      const probeKey = '__hongguo_web_probe__';
      storage.setItem(probeKey, '1');
      storage.removeItem(probeKey);
      localStorageAvailable = true;
    }
  } catch {
    localStorageAvailable = false;
  }

  const mediaSourceAvailable = Boolean(
    (windowRef && typeof windowRef.MediaSource === 'function') || typeof globalThis.MediaSource === 'function',
  );
  const nativeHls = canPlay(video, 'application/vnd.apple.mpegurl') || canPlay(video, 'application/x-mpegURL');

  return {
    nativeHls,
    mp4: canPlay(video, 'video/mp4'),
    mediaSource: mediaSourceAvailable,
    serviceWorker: Boolean(navigatorRef && 'serviceWorker' in navigatorRef),
    localStorage: localStorageAvailable,
    notification: Boolean(navigatorRef && 'Notification' in navigatorRef),
    share: Boolean(navigatorRef && typeof navigatorRef.share === 'function'),
  };
}
