const axios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('node:url');
const { normalizeDownloadQuality } = require('./download-quality');
const { isPublicMediaUrl, webMediaRequestOptions } = require('./web-media-guard');
const { routeDiagnostic, playbackFailureMessage, safeCode } = require('./playback-diagnostics');
const { createPlaybackManager } = require('./playback-manager');
const { createPlaybackDiagnostics } = require('./playback-diagnostics');
const { throwIfAborted, abortError } = require('./request-signal');
const { isMediaExpired } = require('./media-url-manager');
const { compatibleCoverUrl } = require('./cover-url');
const { classifyPlaybackError, isProtectedPlaybackError } = require('./playback-errors');
const { OFFICIAL_WEB_PROFILE, publicEpisodePermission, publicMovieDuration,
  resolveOfficialPublicPlayback } = require('./official-web-playback');
const { readScriptBlocks } = require('./html-script-blocks');
let playbackManager;
function getPlaybackManager() {
  playbackManager ||= createPlaybackManager({ resolve: resolvePlayUrlSingle, diagnostics: playbackDiagnostics });
  return playbackManager;
}
const playbackDiagnostics = createPlaybackDiagnostics({ appVersion: require('../../package.json').version });

const UA = "com.phoenix.read/71532 (Linux; U; Android 9; SM-N9860; Build/PQ3A.190705.10241111;tt-ok/3.12.13.20)";
const VIDEO_REFERER = "https://novelquickapp.com/";

// ===== 优先使用官网网页版，App 接口保留为回退 =====
// 官网 player 页是服务端渲染的：完整分集 vid 列表与可直接下载的 MP4 直链
// 都内嵌在 HTML 里，无需任何签名。走的是官网对普通用户开放的同一层。
const SITE_ORIGIN = "https://hongguoduanju.com";
const WEB_UA = (() => {
  const product = `HongGuo-PC/${require('../../package.json').version}`;
  if (process.versions?.electron && process.versions?.chrome) {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36 Electron/${process.versions.electron} ${product}`;
  }
  // Node regression tools identify the installed desktop runtime truthfully too.
  try { return `${product} Electron/${require('electron/package.json').version}`; }
  catch (_) { return `${product} Node/${process.versions?.node || 'unknown'}`; }
})();
const WEB_REFERER = SITE_ORIGIN + "/";
const API_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const WEB_HTML_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/**
 * 已签名 App 接口调用封装（重试、空响应与 logid 诊断）
 * request 由 app-source 的签名器生成：{ url, body, headers }
 */
async function apiCall(request, retries = 3, timeout = 25000, deadline = 0, abortSignal) {
  for (let i = 0; i < retries; i++) {
    throwIfAborted(abortSignal);
    const remaining = deadline ? deadline - Date.now() : timeout;
    if (remaining <= 0) throw new Error('请求超时');
    const signal = {}; // 供错误信息回溯（HTTP 状态 / 字节数 / CDN logid）
    try {
      const res = await axios.post(request.url, request.body, {
        headers: request.headers,
        timeout: Math.min(timeout, remaining),
        signal: abortSignal,
        maxContentLength: API_MAX_RESPONSE_BYTES,
        maxBodyLength: API_MAX_RESPONSE_BYTES,
        // 200 + 空 body 时 axios 会解析成 ''，这里统一按原始字节处理便于判断
        responseType: 'arraybuffer',
        transformResponse: [(d) => d],
      });
      signal.status = res.status;
      signal.logid = res.headers?.['x-tt-logid'];
      const buf = Buffer.from(res.data || []);
      signal.bytes = buf.length;
      if (res.status !== 200) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (buf.length === 0) {
        // Empty bodies identify a response failure; they do not establish its authorization cause.
        const err = new Error(
          `接口返回空响应（HTTP 200，0 字节）${signal.logid ? ' logid=' + signal.logid : ''}`
        );
        err.code = 'EMPTY_RESPONSE';
        err.emptyResponse = true;
        err.detail = signal;
        throw err;
      }
      const text = buf.toString('utf8');
      try {
        return JSON.parse(require('./app-source').preserveLargeJsonIntegers(text, ['vid', 'series_id']));
      } catch (e) {
        const err = new Error(`响应不是合法 JSON（HTTP 200，${buf.length} 字节）: ${text.slice(0, 100)}`);
        err.detail = signal;
        throw err;
      }
    } catch (err) {
      throwIfAborted(abortSignal);
      if ([401, 403, 429].includes(Number(err?.response?.status))) throw err;
      if (i === retries - 1) {
        if (err.detail === undefined) err.detail = signal;
        throw err;
      }
      // A 200 with no body has no transient payload. Retrying the same request
      // only adds latency and misleading status text.
      if (err.emptyResponse) {
        if (err.detail === undefined) err.detail = signal;
        throw err;
      }
      const wait = 2000 * (i + 1);
      if (deadline && Date.now() + wait >= deadline) {
        if (err.detail === undefined) err.detail = signal;
        throw err;
      }
      // Cancellation must not sit out the backoff: a user who navigates away
      // would otherwise keep an episode-list request alive for up to six seconds.
      await new Promise((resolve, reject) => {
        const onAbort = () => { clearTimeout(timer); reject(abortError(abortSignal)); };
        const timer = setTimeout(() => { abortSignal?.removeEventListener('abort', onAbort); resolve(); }, wait);
        if (abortSignal?.aborted) { clearTimeout(timer); reject(abortError(abortSignal)); return; }
        abortSignal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  }
}

// ===== 官网网页版数据源实现 =====

const responseCache = new Map();
const pendingRequests = new Map();
const pendingSignals = new WeakMap();
const failedWebMedia = new Map();

/** A real media GET failed; keep retries off that episode's web CDN briefly. */
function markWebMediaFailure(playInfo) {
  if (playInfo?.source !== 'web' || !playInfo.vid) return;
  failedWebMedia.set(String(playInfo.vid), Date.now() + 5 * 60 * 1000);
  if (failedWebMedia.size > 128) failedWebMedia.delete(failedWebMedia.keys().next().value);
}

/** 仅保留短期成功结果；重复点击共享请求，失败后立即允许重试。 */
async function cachedRequest(key, ttl, load, { force = false, signal } = {}) {
  throwIfAborted(signal);
  const cached = responseCache.get(key);
  if (!force && cached && cached.expires > Date.now()) return cached.value;
  responseCache.delete(key);
  const pending = pendingRequests.get(key);
  if (!force && pending && !pendingSignals.get(pending)?.aborted) return pending;
  const request = Promise.resolve().then(load).then(value => {
    // A forced lookup owns the cache even if an older request finishes later.
    if (pendingRequests.get(key) === request) {
      responseCache.set(key, { value, expires: Date.now() + ttl });
      if (responseCache.size > 128) responseCache.delete(responseCache.keys().next().value);
    }
    return value;
  }).finally(() => {
    if (pendingRequests.get(key) === request) pendingRequests.delete(key);
  });
  pendingRequests.set(key, request);
  if (signal) pendingSignals.set(request, signal);
  return request;
}

/** MP4 直链：去掉 HTML 转义并剥掉 Range 头，让 CDN 回整段 */
function normalizeVideoUrl(raw) {
  return String(raw || '')
    .replace(/\\u002F/g, '/')
    .replace(/\\u0026/g, '&')
    .replace(/&amp;/g, '&')
    .replace(/([?&])Range=[^&]*/gi, '$1')
    .replace(/[?&]$/, '');
}

/** 拉取官网页面 HTML */
async function fetchSiteHtml(url, timeout = 30000, signal, { trustedOfficialDns = false } = {}) {
  let guarded = {};
  if (trustedOfficialDns) {
    try {
      if (new URL(url).origin === SITE_ORIGIN) {
        guarded = { ...webMediaRequestOptions(url, { trustedOfficialDns: true }), adapter: 'http' };
      }
    } catch (_) { /* a malformed URL is rejected by axios below */ }
  }
  const res = await axios.get(url, {
    ...guarded,
    headers: {
      'User-Agent': WEB_UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Referer': WEB_REFERER,
    },
    timeout,
    responseType: 'text',
    maxContentLength: WEB_HTML_MAX_RESPONSE_BYTES,
    maxBodyLength: WEB_HTML_MAX_RESPONSE_BYTES,
    maxRedirects: 5,
    signal,
  });
  return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
}

/**
 * 从官网 player 页内嵌 JSON 取完整分集列表
 * vid_list 按下标即集数顺序（下标 i → 第 i+1 集）
 */
function parseEpisodeListHtml(html, seriesId) {
  const router = require('./catalog').readRouterData(html);
  const data = router.loaderData?.['player_(series_id)/page']
    ?? router.loaderData?.['player_(series_id)/(vid)/page']
    ?? router.loaderData?.detail_page;
  const detail = data?.seriesDetail;
  // Read identity and episodes from the same current-player object, never recommendations.
  if (!data || data.isSuccess === false || !/^\d{1,30}$/.test(String(detail?.series_id || '')) ||
      String(detail.series_id) !== String(seriesId) ||
      (data.series_id != null && String(data.series_id) !== String(seriesId))) {
    throw new Error('官网返回的剧集与请求不一致或缺少剧集身份');
  }
  if (!Array.isArray(detail.vid_list)) throw new Error('官网页面未找到分集数据（vid_list）');
  const vids = detail.vid_list.map(String);
  if (vids.some(vid => !/^\d{1,30}$/.test(vid)) || new Set(vids).size !== vids.length) {
    throw new Error('官网分集数据异常');
  }
  if (!vids.length) throw new Error('官网分集列表为空');

  const seriesTitle = typeof detail.series_name === 'string' ? detail.series_name : '未命名短剧';
  // The web detail answers HEIC covers, which Chromium cannot decode.
  const cover = compatibleCoverUrl(typeof detail.series_cover === 'string' ? detail.series_cover : '');
  const accessible = detail.accessible_episode_cnt;
  const webAccessibleEpisodes = accessible != null && /^\d+$/.test(String(accessible))
    ? Math.min(Number(accessible), vids.length) : null;

  const episodes = vids.map((vid, i) => ({
    vid,
    vid_index: i + 1,
    title: '',
    series_id: String(seriesId),
    series_title: seriesTitle,
    cover,
    web_available: webAccessibleEpisodes === null ? null : i < webAccessibleEpisodes,
  }));

  return {
    series_id: String(seriesId),
    series_title: seriesTitle,
    cover: cover || (episodes[0] && episodes[0].cover) || '',
    description: typeof detail.series_intro === 'string' ? detail.series_intro : '',
    total: episodes.length,
    web_accessible_episodes: webAccessibleEpisodes,
    episodes,
    source: 'web', // 标记来源，便于排查
  };
}

/**
 * 从官网取单集可直接下载的 MP4 直链
 * 官网页里与当前分集绑定的 VideoObject.contentUrl 是明文 MP4，无 CENC 加密，
 * 因此不需要 spade_a / 解密这一步。
 * sid 已知时用 /player/{sid}/{vid}；未知时退回 /player/_/{vid} 再自行解析。
 */
async function fetchPlayUrlFromWeb(vid, sid, onFailure, options = {}) {
  const candidates = [];
  if (sid) candidates.push(`${SITE_ORIGIN}/player/${encodeURIComponent(sid)}/${encodeURIComponent(vid)}`);
  candidates.push(`${SITE_ORIGIN}/player/_/${encodeURIComponent(vid)}`);

  let lastErr = null;
  for (const url of candidates) {
    try {
      throwIfAborted(options.signal);
      const html = await fetchSiteHtml(url, 4000, options.signal);
      const router = require('./catalog').readRouterData(html);
      const data = router.loaderData?.['player_(series_id)/(vid)/page'];
      const actualSid = String(data?.series_id || '');
      lastErr = { code: !data ? 'MISSING_MODEL' : data.isSuccess === false ? 'BUSINESS_REJECTED'
        : data.publicVideoSeo?.available === false ? 'NO_PLAYABLE_SOURCE' : 'INVALID_RESPONSE' };
      if (data?.isSuccess === false) throw Object.assign(new Error('官网接口返回业务错误'), { code: 'BUSINESS_REJECTED' });
      if (!data || !/^\d+$/.test(actualSid) ||
          (sid && actualSid !== String(sid)) || String(data.seriesDetail?.series_id) !== actualSid) continue;
      if (data.protectedPlayback === true) {
        // The official player uses a public API for explicitly permitted episodes;
        // its SEO video alone can be a preview and is never used here.
        try {
          return await resolveOfficialPublicPlayback(data, { ...options, vid, seriesId: actualSid,
            userAgent: WEB_UA, forceRefresh: options.force === true, parseBoxes,
            request: config => config.method === 'POST'
              ? axios.post(config.url, config.data, config) : axios.get(config.url, config),
          });
        } catch (error) { throwIfAborted(options.signal); lastErr = error; break; }
      }
      // Older public HTML must establish the same permission and complete-media
      // evidence as the current official route before its JSON-LD URL is usable.
      const permission = publicEpisodePermission(data, vid, actualSid);
      if (!permission.duration) throw Object.assign(new Error('官网未提供本集完整时长证据'), { code: 'PREVIEW_ONLY' });
      if (String(data.vid) !== String(vid)) continue;
      if (data.publicVideoSeo?.available !== true || String(data.publicVideoSeo.itemId) !== String(vid)
          || String(data.publicVideoSeo.seriesId) !== actualSid) continue;
      // Bind media to the current player, never a recommended video's URL elsewhere in the page.
      const matchesPlayer = (value, videoUrl) => {
        try {
          const target = new URL(value);
          return target.origin === SITE_ORIGIN && !target.username && !target.password &&
            (target.pathname === `/player/${actualSid}/${String(vid)}` ||
              // The current canonical page omits vid; its official media path must still identify this episode.
              target.pathname === `/player/${actualSid}` && videoUrl.origin === SITE_ORIGIN &&
                videoUrl.pathname.startsWith(`/video/public/${String(vid)}/`));
        } catch (_) { return false; }
      };
      for (const script of readScriptBlocks(html)) {
        if (!/\btype\s*=\s*["']application\/ld\+json["']/i.test(script.attributes)) continue;
        let video;
        try { video = JSON.parse(script.text); } catch (_) { continue; }
        if (video?.['@type'] !== 'VideoObject') continue;
        let videoUrl;
        try { videoUrl = new URL(normalizeVideoUrl(video.contentUrl)); } catch (_) { continue; }
        if (!matchesPlayer(video.url, videoUrl) || (video['@id'] && !matchesPlayer(video['@id'], videoUrl))) continue;
        if (!isPublicMediaUrl(videoUrl.href)) { lastErr = { code: 'SECURITY_BLOCKED' }; continue; }
        if (/\.mpd$/i.test(videoUrl.pathname)) throw Object.assign(new Error('当前播放器不支持 DASH 媒体清单'), {
          code: 'UNSUPPORTED_MEDIA_FORMAT', faultCode: 'MEDIA_FORMAT_UNSUPPORTED', stage: 'source',
        });
        let metadata;
        try {
          const limit = OFFICIAL_WEB_PROFILE.metadataBytes;
          metadata = await axios.get(videoUrl.href, { ...webMediaRequestOptions(videoUrl.href), maxRedirects: 0,
            headers: { Range: `bytes=0-${limit - 1}`, 'User-Agent': WEB_UA, Referer: WEB_REFERER },
            signal: options.signal, timeout: OFFICIAL_WEB_PROFILE.timeouts.metadataMs, responseType: 'arraybuffer',
            maxContentLength: limit, maxBodyLength: limit });
          const duration = publicMovieDuration(metadata, permission.duration, parseBoxes);
          throwIfAborted(options.signal);
          return { url: videoUrl.href, format: 'mp4', duration, expectedDuration: permission.duration,
            officialPublicPlayback: true, spadeA: null, codec: '', source: 'web', vid: String(vid),
            userAgent: WEB_UA, referer: WEB_REFERER };
        } catch (error) {
          error.stage = 'media';
          const status = Number(error.status || error.response?.status || metadata?.status);
          if (Number.isInteger(status) && status >= 100 && status <= 599) { error.status = status; error.httpStatus = status; }
          error.faultCode ||= classifyPlaybackError(error, { stage: 'media' });
          throw error;
        }
      }
    } catch (e) {
      throwIfAborted(options.signal);
      lastErr = e;
      if (e.stage === 'media' || isProtectedPlaybackError(e)
          || ['ACCOUNT_REQUIRED', 'ACCOUNT_ACCESS_DENIED', 'ACCOUNT_UNAUTHORIZED', 'BUSINESS_REJECTED'].includes(e.code)
          || [401, 403, 429].includes(Number(e.httpStatus || e.status || e.response?.status))) break;
    }
  }
  if (lastErr) console.warn('[Web] 取播放直链失败:', sourceFailure('web', lastErr).message);
  onFailure?.(lastErr);
  return null;
}

/**
 * 分享链接 -> series_id
 */
function shareHttpUrl(value, base) {
  // Validate before Axios or URL parsing: network timeouts cannot stop synchronous data: parsing.
  if (typeof value !== 'string' || value.length > 4096 || /[\s\\]/.test(value)) {
    throw new Error('分享链接无效或过长');
  }
  let url;
  try { url = new URL(value, base); }
  catch (_) { throw new Error('请输入有效的 HTTP 或 HTTPS 分享链接'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 4096) {
    throw new Error('仅支持不含账号密码的 HTTP 或 HTTPS 分享链接');
  }
  if (!isPublicMediaUrl(url.href)) throw new Error('分享链接必须指向公网 HTTP 或 HTTPS 地址');
  return url.href;
}

/** 直接从分享 URL 里取剧集编号；取到就不需要再发网络请求。 */
function seriesIdFromShareUrl(value) {
  let url;
  try { url = new URL(value); } catch (_) { return ''; }
  const direct = url.searchParams.get('video_series_id') || url.searchParams.get('series_id');
  if (/^\d{1,30}$/.test(direct || '')) return direct;
  const player = url.pathname.match(/^\/player\/(\d{1,30})(?:\/|$)/);
  if (player) return player[1];
  const scheme = url.searchParams.get('schemeParams');
  if (scheme) {
    try {
      const raw = decodeURIComponent(scheme);
      const match = raw.match(/"video_id"\s*:\s*"(\d{1,30})"/);
      if (match) return match[1];
    } catch (_) { /* 可选参数损坏时继续走页面解析 */ }
  }
  return '';
}

async function resolveSeriesId(shareUrl) {
  if (typeof shareUrl !== 'string' || shareUrl.length > 8192) throw new Error('分享内容无效或过长');
  const trimmed = shareUrl.trim();
  if (trimmed.startsWith('custom:')) {
    if (!/^custom:[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}:\d{1,30}$/i.test(trimmed)) throw new Error('自定义剧集编号无效');
    require('./custom-source').assertEnabled(trimmed);
    return trimmed.toLowerCase();
  }
  if (/^\d{1,30}$/.test(trimmed)) return trimmed;
  const linkPattern = /https?:\/\/[^\s<>"'，。！？；、【】（）]+/gi;
  // An explicit ID outside URLs is local input; attached links need not be visited or validated.
  const textId = trimmed.replace(linkPattern, ' ').match(/(?:^|[^A-Za-z0-9_])(?:video_)?series_id["']?\s*[:=]\s*["']?(\d{1,30})(?![A-Za-z0-9_])/i)?.[1];
  if (textId) return textId;
  const link = trimmed.match(linkPattern)?.[0];
  let finalUrl = link ? shareHttpUrl(link.replace(/[),.;!]+$/, '')) : '';
  // Decode URL values separately so encoded digits cannot be truncated by the text matcher.
  const initialId = finalUrl ? seriesIdFromShareUrl(finalUrl) : '';
  if (initialId) return initialId;
  if (!finalUrl) throw new Error('请输入有效的 HTTP 或 HTTPS 分享链接，或剧集 ID');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  let bodyText;
  try {
    for (let redirects = 0; ; redirects++) {
      const res = await axios.get(finalUrl, {
        ...webMediaRequestOptions(finalUrl),
        headers: { 'User-Agent': WEB_UA },
        adapter: 'http',
        timeout: 25000,
        signal: controller.signal,
        responseType: 'text',
        transformResponse: [(data) => data],
        maxContentLength: 2 * 1024 * 1024,
        maxBodyLength: 1024,
        // Follow manually so every Location is bounded and validated before Axios sees it.
        maxRedirects: 0,
        validateStatus: (status) => (status >= 200 && status < 300) || [301, 302, 303, 307, 308].includes(status),
      });
      if (res.status >= 300 && res.status < 400) {
        if (redirects >= 5) throw new Error('分享链接跳转次数过多');
        finalUrl = shareHttpUrl(res.headers.location, finalUrl);
        const redirectId = seriesIdFromShareUrl(finalUrl);
        if (redirectId) return redirectId;
        continue;
      }
      bodyText = typeof res.data === 'string' ? res.data : '';
      break;
    }
  } catch (error) {
    const reason = controller.signal.aborted
      ? '分享链接加载超时，请重试'
      : `分享链接加载失败：${error.message || '请检查链接后重试'}`;
    throw new Error(reason);
  } finally { clearTimeout(timer); }

  const urlId = seriesIdFromShareUrl(finalUrl);
  if (urlId) return urlId;
  const match = bodyText.match(/video_series_id=(\d{1,30})(?!\d)/)
    || bodyText.match(/"(?:video_id|series_id)"\s*:\s*"(\d{1,30})"/);
  if (match) return match[1];
  throw new Error('无法从分享链接解析剧集 ID');
}

/**
 * 获取全集剧集列表
 */
async function fetchEpisodeList(seriesId, options = {}) {
  throwIfAborted(options.signal);
  if (String(seriesId).startsWith('hema:')) throw new Error('河马来源已移除');
  if (String(seriesId).startsWith('custom:')) return require('./custom-source').fetchEpisodeList(seriesId);
  if (String(seriesId).startsWith('xifan:')) return require('./xifan').fetchEpisodeList(seriesId);
  if (options.signal) return fetchEpisodeListFresh(seriesId, { deadline: Number(options.deadline) || 0, signal: options.signal });
  return cachedRequest(`episodes:${seriesId}`, 60000,
    () => fetchEpisodeListFresh(seriesId, { deadline: Number(options.deadline) || 0 }),
    { force: options.force === true });
}

function describeWebLoadError(error) {
  const message = String(error?.message || '');
  if (error?.code === 'ERR_CANCELED' || /aborted|canceled|timeout|ECONNABORTED|ETIMEDOUT/i.test(message)) {
    return '加载超时或连接中断';
  }
  return message || '加载失败';
}

async function fetchEpisodeListFromWeb(seriesId, deadline = 0, signal) {
  throwIfAborted(signal);
  // Some /player pages are served from a broken CDN edge (hang then abort), while the
  // detail route for the same series is healthy. Race both; parse whichever is valid.
  const id = String(seriesId);
  const race = async (timeout, trustedOfficialDns) => {
    throwIfAborted(signal);
    const budget = deadline ? Math.min(timeout, deadline - Date.now()) : timeout;
    if (budget <= 0) throw new Error('加载超时或连接中断');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const attempts = [
      () => fetchSiteHtml(`${SITE_ORIGIN}/player/${encodeURIComponent(id)}`, budget, controller.signal, { trustedOfficialDns }),
      () => fetchSiteHtml(`${SITE_ORIGIN}/detail?series_id=${encodeURIComponent(id)}`, budget, controller.signal, { trustedOfficialDns }),
    ].map(run => run().then(html => parseEpisodeListHtml(html, id)));
    attempts.forEach(promise => promise.catch(() => {}));
    try { return await Promise.any(attempts); }
    catch (aggregate) { throw aggregate.errors?.[0] || aggregate; }
    finally { controller.abort(); signal?.removeEventListener('abort', abort); }
  };
  // A healthy page normally returns in well under a second. Do not leave the user
  // staring at a hung CDN edge for eight seconds; retry on fresh connections sooner.
  let firstValue = null;
  let firstError = null;
  const first = race(1500, true).then(value => {
    firstValue = value; return value;
  }, error => {
    firstError = error; throw error;
  });
  const hedge = (async () => {
    // Give the first attempt a short head start. A hung CDN edge usually reveals
    // itself within this window; a healthy page has already returned by then.
    const wait = deadline ? Math.min(600, Math.max(0, deadline - Date.now())) : 600;
    await new Promise(resolve => setTimeout(resolve, wait));
    throwIfAborted(signal);
    if (firstValue) return firstValue; // the first attempt won; do not add traffic
    if (deadline && Date.now() >= deadline) throw new Error('加载超时或连接中断');
    // Keep trusted DNS for speed, but also retry the ordinary resolver so a blocked
    // DoH endpoint cannot take the whole episode list down.
    return Promise.any([race(3500, true), race(3500, false)]);
  })();
  try { return await Promise.any([first, hedge]); }
  catch (aggregate) {
    throwIfAborted(signal);
    const nested = (aggregate.errors || [aggregate]).flatMap(error => error?.errors || [error]);
    const second = nested.find(error => error !== firstError) || nested[0] || aggregate;
    throw new Error(`${describeWebLoadError(firstError)}；重试失败：${describeWebLoadError(second)}`);
  }
}

// Complete numeric directory from the reading App bookapi endpoint. The website has
// returned a bot-challenge shell since 2026-12-16 and the signed multi_video_detail
// preload endpoint answers HTTP 200 with an empty body; this read-only directory
// still returns the ordered item_id list plus book metadata.
function parseEpisodeDirectory(payload, seriesId) {
  const sid = String(seriesId);
  if (!payload || typeof payload !== 'object' || Number(payload.code) !== 0 || !payload.data) {
    throw new Error('完整分集接口返回异常');
  }
  const data = payload.data, info = data.book_info || {};
  if (info.book_id != null && String(info.book_id) !== sid) throw new Error('完整分集返回的剧集与请求不一致');
  const rows = data.item_data_list;
  if (!Array.isArray(rows) || !rows.length) throw new Error('完整分集列表为空');
  const vids = rows.map(row => String(row?.item_id ?? ''));
  if (vids.some(vid => !/^\d{1,30}$/.test(vid)) || new Set(vids).size !== vids.length) {
    throw new Error('完整分集编号无效或重复');
  }
  const title = typeof info.book_name === 'string' && info.book_name.trim() ? info.book_name.trim() : '未命名短剧';
  const cover = compatibleCoverUrl(typeof info.thumb_url === 'string' ? info.thumb_url
    : typeof info.expand_thumb_url === 'string' ? info.expand_thumb_url : '');
  const episodes = vids.map((vid, index) => ({
    vid, vid_index: index + 1,
    title: typeof rows[index].title === 'string' ? rows[index].title : '',
    series_id: sid, series_title: title, cover,
  }));
  return {
    series_id: sid, series_title: title, cover,
    description: typeof info.abstract === 'string' ? info.abstract : '',
    total: episodes.length, episodes, source: 'directory',
  };
}

async function fetchEpisodeListFromDirectory(seriesId, { deadline = 0, signal } = {}) {
  const { signedDirectoryRequest } = require('./app-source');
  let lastError = null;
  for (const host of ['a', 'b']) {
    throwIfAborted(signal);
    const remaining = deadline ? deadline - Date.now() : 15000;
    if (remaining <= 0) throw new Error('请求超时');
    try {
      const request = signedDirectoryRequest(seriesId, { host });
      const response = await axios.get(request.url, {
        headers: request.headers, timeout: Math.min(10000, remaining), signal,
        responseType: 'text', transformResponse: [data => data], maxRedirects: 0,
        maxContentLength: API_MAX_RESPONSE_BYTES, validateStatus: () => true,
      });
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      const raw = typeof response.data === 'string' ? response.data : '';
      if (!raw.trim()) throw new Error('接口返回空响应（HTTP 200）');
      let payload;
      try { payload = JSON.parse(raw); } catch { throw new Error('完整分集响应不是合法 JSON'); }
      return parseEpisodeDirectory(payload, seriesId);
    } catch (error) {
      throwIfAborted(signal);
      if (error?.code === 'ERR_CANCELED' || /aborted|canceled|timeout|ECONNABORTED|ETIMEDOUT/i.test(String(error?.message || ''))) {
        // A raw transport abort must stay readable; callers and the UI show this text.
        lastError = new Error('加载超时或连接中断');
      } else {
        lastError = error;
      }
    }
  }
  throw lastError || new Error('完整分集接口暂不可用');
}

async function fetchEpisodeListFresh(seriesId, { deadline = 0, signal } = {}) {
  let webError;
  try {
    return await fetchEpisodeListFromWeb(seriesId, deadline, signal);
  } catch (error) {
    throwIfAborted(signal);
    webError = error;
  }
  // 官网页不再下发明文数字分集编号（2026-11-27 起只有 v1_ 不透明标识，且只给 3 个），
  // 备用接口必须带 V5 签名才返回完整分集；未签名请求一律 HTTP 200 空正文。
  let j, legacyError;
  try {
    const request = require('./app-source').signedEpisodeListRequest(seriesId);
    j = await apiCall(request, 3, 25000, deadline, signal);
  } catch (e) {
    // A cancelled fallback request must stay a cancellation, not become a
    // generic "both sources failed" message the caller would retry.
    throwIfAborted(signal);
    legacyError = e;
  }
  if (legacyError) {
    try {
      return await fetchEpisodeListFromDirectory(seriesId, { deadline, signal });
    } catch (directoryError) {
      throwIfAborted(signal);
      throw new Error(`获取分集失败：官网数据源（${webError.message}），备用接口（${legacyError.message || '请求失败'}），完整目录（${directoryError.message || '请求失败'}）`);
    }
  }
  if (!j || j.code !== 0) {
    throw new Error("detail API 失败: " + JSON.stringify(j || {}).slice(0, 200));
  }
  const d = j.data || {};
  const requested = String(seriesId);
  // Never take the first key from an object: a mismatched response must fail closed.
  const sid = Object.prototype.hasOwnProperty.call(d, requested) ? requested : '';
  if (!sid) {
    throw new Error("备用接口返回的剧集与请求不一致");
  }
  const vd = d[sid]?.video_data || {};
  const validId = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^\d{1,30}$/.test(String(value));
  if (vd.series_id && (!validId(vd.series_id) || String(vd.series_id) !== sid)) {
    throw new Error("备用接口返回的剧集与请求不一致");
  }
  const vl = vd.video_list || [];
  if (!Array.isArray(vl) || vl.some(item => !validId(item?.vid))) {
    throw new Error('备用接口分集编号无效或已失去精度');
  }
  if (vl.some(item => item?.series_id && (!validId(item.series_id) || String(item.series_id) !== sid))) {
    throw new Error("备用接口返回了其他剧集的分集");
  }
  const indexes = vl.map(item => {
    const value = item.vid_index;
    const index = Number(value);
    if ((typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value.trim())))
        || !Number.isSafeInteger(index) || index <= 0) {
      throw new Error('备用接口分集集数无效，无法确认分集映射');
    }
    return index;
  });
  if (new Set(vl.map(item => String(item.vid))).size !== vl.length || new Set(indexes).size !== indexes.length) {
    throw new Error('备用接口分集编号或集数重复，无法确认分集映射');
  }
  const eps = vl.map((item, index) => ({
    vid: String(item.vid),
    vid_index: indexes[index],
    title: item.title || '',
    series_id: String(item.series_id || sid),
    series_title: vd.series_title || '',
    cover: compatibleCoverUrl(vd.series_cover || vd.cover_url || item.cover_url || ''),
  }));
  if (!eps.length) throw new Error('备用接口分集列表为空');
  eps.sort((a, b) => a.vid_index - b.vid_index);
  return {
    series_id: String(sid),
    series_title: vd.series_title || '未命名短剧',
    cover: compatibleCoverUrl(vd.series_cover || vd.cover_url || (eps[0] && eps[0].cover) || ''),
    description: typeof vd.series_intro === 'string' ? vd.series_intro : '',
    total: eps.length,
    episodes: eps,
  };
}

/**
 * 单条视频流的清晰度评分
 * 返回 { defNum, pixels, bitrate }，数值越大越清晰
 */
function streamScore(v) {
  const meta = v.video_meta || {};
  const defStr = String(meta.definition || '');
  let defNum = 0;
  const m = defStr.match(/(\d+)\s*p/i);
  if (m) {
    defNum = parseInt(m[1], 10);
  } else {
    const map = { '4k': 2160, '2k': 1440, 'fhd': 1080, 'fullhd': 1080, 'hd': 720, 'sd': 480, 'ld': 360 };
    defNum = map[defStr.toLowerCase()] || 0;
  }
  const w = parseInt(meta.vwidth, 10) || 0;
  const h = parseInt(meta.vheight, 10) || 0;
  if (w > 0 && h > 0) defNum = Math.min(w, h);
  const bitrate = parseInt(meta.bitrate || meta.real_bitrate, 10) || 0;
  return { defNum, pixels: w * h, bitrate };
}

/**
 * 解析单个 video_model JSON
 * 选流优先级：H.264 兼容性 > 短边分辨率（无尺寸时用标签） > 像素 > 码率
 */
function parseModelVideo(vm) {
  if (typeof vm !== 'string') return [null, null, null];
  let vmj;
  try {
    vmj = JSON.parse(vm);
  } catch (e) {
    return [null, null, null];
  }
  const vl = vmj.video_list || [];
  const rank = (codec) => {
    if (['h264', 'avc', 'avc1'].includes(codec)) return 0;
    if (['h265', 'h265_hvc1', 'hevc', 'hvc1', 'hev1', 'bytevc1'].includes(codec)) return 1;
    return 2;
  };
  // 比较两条流：返回 >0 表示 a 更适合播放
  const cmp = (a, b) => {
    if (a.codecRank !== b.codecRank) return b.codecRank - a.codecRank; // rank 越小越好
    if (a.defNum !== b.defNum) return a.defNum - b.defNum;
    if (a.pixels !== b.pixels) return a.pixels - b.pixels;
    return a.bitrate - b.bitrate;
  };
  let best = null;
  let bestScore = null;
  for (const v of Object.values(vl)) {
    let url;
    for (const raw of [v.main_url, v.backup_url]) {
      try {
        const candidate = new URL(normalizeVideoUrl(raw));
        if (['https:', 'http:'].includes(candidate.protocol) && !candidate.username && !candidate.password) {
          url = candidate.href;
          break;
        }
      } catch (_) {}
    }
    if (!url) continue;
    const codec = String(v.video_meta?.codec_type || '').toLowerCase();
    const ei = v.encrypt_info || {};
    const s = { ...streamScore(v), codecRank: rank(codec) };
    if (!bestScore || cmp(s, bestScore) > 0) {
      bestScore = s;
      best = [url, ei.spade_a || null, codec];
    }
  }
  return best || [null, null, null];
}

/**
 * 获取单集播放直链与 spade_a 加密 key
 */
async function fetchPlayUrlSingle(vid, sid, options = {}) {
  try { return await getPlaybackManager().resolve(vid, sid, options); }
  catch (error) {
    return { url: null, ...playbackErrorEvidence(error), error: playbackFailureMessage(error) };
  }
}

async function resolvePlayUrlSingle(vid, sid, options = {}) {
  try {
    throwIfAborted(options.signal);
    const quality = normalizeDownloadQuality(options.quality);
    if (String(vid).startsWith('hema:') || String(sid).startsWith('hema:')) {
      throw Object.assign(new Error('该来源已移除，无法继续播放。'), { code: 'SOURCE_REMOVED' });
    }
    if (String(vid).startsWith('custom:') || String(sid).startsWith('custom:')) return require('./custom-source').fetchPlayUrlSingle(vid, sid, options);
    if (String(vid).startsWith('xifan:') || String(sid).startsWith('xifan:')) return require('./xifan').fetchPlayUrlSingle(vid, sid);
    const skipWeb = (failedWebMedia.get(String(vid)) || 0) > Date.now();
    const allowLowerQuality = options.allowLowerQuality === true && quality !== 'auto';
    const cacheKey = `play:${sid || ''}:${vid}${quality === 'auto' ? '' : `:${quality}`}${skipWeb ? ':fallback' : ''}${allowLowerQuality ? ':lower-quality' : ''}`;
    if (isMediaExpired(responseCache.get(cacheKey)?.value)) responseCache.delete(cacheKey);
    const result = await cachedRequest(cacheKey, 30000, () => quality === 'auto'
      ? fetchPlayUrlFresh(vid, sid, skipWeb, options)
      : fetchAppPlayUrlForQuality(vid, sid, quality, allowLowerQuality, options), options);
    // Last-resort web recovery must not replace App priority during the penalty window.
    if (skipWeb && result.source === 'web' && responseCache.get(cacheKey)?.value === result) responseCache.delete(cacheKey);
    return result;
  } catch (error) {
    return { url: null, spadeA: null, codec: null, error: playbackFailureMessage(error),
      ...playbackErrorEvidence(error),
      ...(error.sources ? { sources: error.sources } : {}),
      ...(error.routeTrace ? { routeTrace: error.routeTrace } : {}) };
  }
}

async function fetchAppPlayUrlForQuality(vid, sid, quality, allowLowerQuality, options = {}) {
  try {
    const result = await require('./app-source').fetchAppPlayUrl(String(vid), { ...options, quality, allowLowerQuality });
    return { ...result, routeTrace: [routeDiagnostic('app', {
      attempted: true, status: 'address-found', initialization: 'unknown',
      anonymousAccess: 'unknown', mediaAddress: true,
    })] };
  } catch (error) {
    throwIfAborted(options.signal);
    const failure = sourceFailure('app', error);
    const initialization = error.code === 'DEVICE_REGISTRATION_FAILED'
      ? 'failed'
      : 'completed';
    const sources = [failure], routeTrace = [routeDiagnostic('app', {
      attempted: true, status: 'failed', initialization, code: failure.code,
    })];
    if (allowLowerQuality && failure.code === 'EMPTY_RESPONSE') {
      const web = await fetchPlayUrlFromWeb(vid, sid, webError => {
        const failed = sourceFailure('web', webError);
        sources.push(failed);
        routeTrace.push(routeDiagnostic('web', { attempted: true, status: 'failed', code: failed.code,
          anonymousAccess: ['PREVIEW_ONLY', 'WEB_EPISODE_UNAVAILABLE'].includes(failed.code) ? 'denied' : 'unknown' }));
      }, options);
      throwIfAborted(options.signal);
      if (web?.url) return { ...web, routeTrace: [...routeTrace, routeDiagnostic('web', {
        attempted: true, status: 'address-found', anonymousAccess: 'explicitly-allowed', mediaAddress: true,
      })] };
    }
    throw unavailableSources(sources, allowLowerQuality ? 'auto' : quality, routeTrace);
  }
}

function playbackErrorEvidence(error = {}) {
  if (!error || typeof error !== 'object') return {};
  const stage = ['source', 'media', 'hls', 'manifest', 'segment', 'decrypt', 'decode', 'player', 'first-frame'].includes(error.stage)
    ? error.stage : '';
  const status = Number(error.httpStatus || error.status || error.response?.status);
  const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
  const code = safeCode(error.code) || (httpStatus >= 300 ? `HTTP_${httpStatus}` : '');
  const faultCode = classifyPlaybackError(error, { stage: stage || 'source' });
  return { ...(code ? { code } : {}), ...(faultCode ? { faultCode } : {}),
    ...(httpStatus ? { status: httpStatus, httpStatus } : {}), ...(stage ? { stage } : {}) };
}

function sourceFailure(source, error) {
  error ||= {};
  const describe = values => ({ source, ...playbackErrorEvidence(error), ...values });
  const message = String(error?.message || '');
  const code = String(error?.code || '');
  if (isProtectedPlaybackError(error)) return describe({ code: 'DRM_UNSUPPORTED',
    message: playbackFailureMessage({ code: 'DRM_UNSUPPORTED' }) });
  const faultCode = classifyPlaybackError(error, { stage: error.stage || 'source' });
  if (code === 'WEB_EPISODE_UNAVAILABLE') return describe({ code,
    message: '官网当前播放入口不提供本集，请在官方客户端查看可用播放方式。' });
  const mediaFailures = {
    MEDIA_URL_EXPIRED: '视频地址已过期，需要重新获取片源',
    CDN_UNAVAILABLE: '视频线路暂时不可用，请重新连接',
    MEDIA_DECRYPT_FAILED: '公开视频仍含加密轨道，未尝试额外解密',
  };
  if (Object.hasOwn(mediaFailures, faultCode)) return describe({ code: safeCode(code) || faultCode, message: mediaFailures[faultCode] });
  if (code === 'DEVICE_REGISTRATION_FAILED') {
    const reason = String(error.registrationFailure || '');
    return describe({ code: /^(?:TIMEOUT|NETWORK_ERROR|HTTP_[3-5]\d{2})$/.test(reason) ? reason : code,
      message: '官方服务暂未提供可用播放信息' });
  }
  const status = Number(error?.httpStatus || error?.status || error?.response?.status || message.match(/HTTP\s+(\d{3})/)?.[1]);
  if (Number.isInteger(status) && status >= 300 && status <= 599) return describe({ code: `HTTP_${status}`, status, httpStatus: status, message: `请求失败（HTTP ${status}）` });
  const identityFailures = {
    ACCOUNT_EXPIRED: '账号登录已失效，请重新扫码登录',
    ACCOUNT_UNAUTHORIZED: '官方服务未授权本次播放请求',
    DEVICE_IDENTITY_EXPIRED: '播放设备身份已失效，请重新初始化播放会话',
    SIGNATURE_INVALID: '官方服务未通过本次播放请求校验',
    API_FORBIDDEN: '官方服务拒绝本次播放请求',
    API_RATE_LIMITED: '播放请求过于频繁，请稍后重试',
  };
  if (Object.hasOwn(identityFailures, faultCode)) return describe({ code: faultCode, message: identityFailures[faultCode] });
  if (code === 'SECURITY_BLOCKED' || code.startsWith('ERR_WEB_MEDIA_')) return describe({ code: 'SECURITY_BLOCKED', message: '片源地址被安全校验阻止' });
  if (code === 'EMPTY_RESPONSE' || faultCode === 'API_EMPTY_RESPONSE' || error?.emptyResponse || /接口返回空响应/.test(message)) {
    return describe({ code: 'EMPTY_RESPONSE', message: '播放接口返回空响应，未取得本集播放信息' });
  }
  if (['ECONNABORTED', 'ETIMEDOUT', 'TIMEOUT'].includes(code) || /超时|timeout/i.test(message)) return describe({ code: 'TIMEOUT', message: '请求超时' });
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ERR_NETWORK', 'ERR_CANCELED'].includes(code)) return describe({ code: 'NETWORK_ERROR', message: '网络连接失败，请稍后重试' });
  if (code === 'PREVIEW_ONLY') return describe({ code, message: '网页仅提供预览，未作为完整片源' });
  if (code === 'QUALITY_UNAVAILABLE') return describe({ code, message: ['720p', '1080p'].includes(error?.quality)
    ? `本集暂无尺寸可确认且满足 ${error.quality} 的 H.264/HEVC 片源，未降级` : '未取得满足所选清晰度的片源，未降级' });
  if (code === 'NO_COMPATIBLE_SOURCE') return describe({ code, message: '本集暂未提供兼容的 H.264/HEVC 片源' });
  if (code === 'UNSUPPORTED_MEDIA_FORMAT') return describe({ code, message: '当前播放器不支持此媒体格式' });
  if (code === 'BUSINESS_REJECTED') return describe({ code, message: '接口返回业务错误，未取得本集播放信息' });
  if (code === 'MISSING_MODEL' || /未返回目录数据/.test(message)) return describe({ code: 'MISSING_MODEL', message: '接口未返回本集片源模型' });
  if (code === 'INVALID_RESPONSE' || /空响应|有效数据|目录数据不完整|JSON/.test(message)) return describe({ code: 'INVALID_RESPONSE', message: '片源数据无法解析' });
  return describe({ code: 'NO_PLAYABLE_SOURCE', message: '暂未取得有效片源' });
}

function unavailableSources(sources, quality = 'auto', routeTrace = []) {
  const protectedPlayback = isProtectedPlaybackError({ sources });
  const error = new Error(protectedPlayback ? playbackFailureMessage({ code: 'DRM_UNSUPPORTED' }) : quality === 'auto'
    ? '当前内容暂时无法播放，请稍后重试。'
    : `当前所选清晰度 ${quality} 暂不可用。`);
  error.code = protectedPlayback ? 'DRM_UNSUPPORTED' : 'SOURCE_UNAVAILABLE';
  error.sources = sources;
  error.routeTrace = routeTrace;
  return error;
}

async function fetchPlayUrlFresh(vid, sid, skipWeb = false, options = {}) {
  const sources = [];
  const routeTrace = [];
  const web = !skipWeb && await fetchPlayUrlFromWeb(vid, sid, error => {
    const failure = sourceFailure('web', error);
    sources.push(failure);
    routeTrace.push(routeDiagnostic('web', {
      attempted: true, status: 'failed',
      anonymousAccess: ['PREVIEW_ONLY', 'WEB_EPISODE_UNAVAILABLE'].includes(failure.code) ? 'denied' : 'unknown',
      code: failure.code,
    }));
  }, options);
  throwIfAborted(options.signal);
  // A missing public HTML route is not a refusal from the independent App provider.
  if (sources.some(item => (!item.stage || item.stage === 'source') && /^HTTP_4\d{2}$/.test(item.code)
    && !['HTTP_404', 'HTTP_410'].includes(item.code) || ['BUSINESS_REJECTED', 'ACCOUNT_REQUIRED',
    'ACCOUNT_EXPIRED', 'ACCOUNT_UNAUTHORIZED', 'API_FORBIDDEN', 'API_RATE_LIMITED', 'DRM_UNSUPPORTED'].includes(item.code))) {
    throw unavailableSources(sources, 'auto', routeTrace);
  }
  if (skipWeb) routeTrace.push(routeDiagnostic('web', { status: 'skipped' }));
  if (web && web.url) return { ...web, routeTrace: [...routeTrace, routeDiagnostic('web', {
    attempted: true, status: 'address-found', anonymousAccess: 'explicitly-allowed', mediaAddress: true,
  })] };

  try {
    const result = await require('./app-source').fetchAppPlayUrl(String(vid), options);
    return { ...result, routeTrace: [...routeTrace, routeDiagnostic('app', {
      attempted: true, status: 'address-found', initialization: 'unknown',
      anonymousAccess: 'unknown', mediaAddress: true,
    })] };
  } catch (error) {
    throwIfAborted(options.signal);
    const failure = sourceFailure('app', error);
    sources.push(failure);
    routeTrace.push(routeDiagnostic('app', {
      attempted: true, status: 'failed',
      initialization: error.code === 'DEVICE_REGISTRATION_FAILED' ? 'failed' : 'completed',
      code: failure.code,
    }));
    if (['HTTP_401', 'HTTP_403', 'HTTP_429', 'BUSINESS_REJECTED', 'ACCOUNT_REQUIRED',
      'ACCOUNT_EXPIRED', 'ACCOUNT_UNAUTHORIZED', 'SIGNATURE_INVALID', 'API_FORBIDDEN', 'API_RATE_LIMITED', 'DRM_UNSUPPORTED'].includes(failure.code)) {
      throw unavailableSources(sources, 'auto', routeTrace);
    }
  }

  // A transient CDN failure changes priority, not permanent source availability.
  if (skipWeb) {
    const lastWeb = await fetchPlayUrlFromWeb(vid, sid, error => {
      const failure = sourceFailure('web', error);
      sources.push(failure);
      routeTrace.push(routeDiagnostic('web', {
        attempted: true, status: 'failed',
        anonymousAccess: ['PREVIEW_ONLY', 'WEB_EPISODE_UNAVAILABLE'].includes(failure.code) ? 'denied' : 'unknown',
        code: failure.code,
      }));
    }, options);
    if (lastWeb?.url) return { ...lastWeb, routeTrace: [...routeTrace, routeDiagnostic('web', {
      attempted: true, status: 'address-found', anonymousAccess: 'explicitly-allowed', mediaAddress: true,
    })] };
  }
  throw unavailableSources(sources, 'auto', routeTrace);
}

/**
 * FFmpeg 兼容 Base64 解码
 */
function avBase64Decode(s) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const table = {};
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = i;
  const dst = [];
  let i = 0;
  while (i + 4 <= s.length) {
    const vals = [];
    let ok = true;
    for (let j = 0; j < 4; j++) {
      const c = s.charCodeAt(i + j);
      if (c in table) {
        vals.push(table[c]);
      } else {
        ok = false;
        break;
      }
    }
    if (!ok) {
      let v = 0;
      for (let j2 = 0; j2 < vals.length; j2++) {
        v = (v << 6) | vals[j2];
      }
      if (vals.length === 3) {
        dst.push((v >> 10) & 0xff);
        dst.push((v >> 2) & 0xff);
      } else if (vals.length === 2) {
        dst.push((v >> 4) & 0xff);
      }
      break;
    }
    const v = (vals[0] << 18) | (vals[1] << 12) | (vals[2] << 6) | vals[3];
    dst.push((v >> 16) & 0xff);
    dst.push((v >> 8) & 0xff);
    dst.push(v & 0xff);
    i += 4;
  }
  return Buffer.from(dst);
}

/**
 * spade_a -> 16 字节 AES Key
 */
function deriveKey(spadeA) {
  if (!spadeA) return null;
  const buf = avBase64Decode(spadeA);
  const L = buf.length;
  if (L < 3) return null;

  const key0 = buf[0] ^ buf[1] ^ buf[2];
  const x27 = key0 - 0x30;
  const w22 = L - key0 + 0x2f;
  if (x27 < 2 || w22 < 2 || w22 > L - 1) return null;

  const x21 = Buffer.from(buf.subarray(1, 1 + w22));
  let w11 = 0x55, w12 = 0xfa, w10 = 0xeb;
  for (let i = 0; i < x21.length; i++) {
    const w13 = x21[i];
    const pc = i.toString(2).split('1').length - 1;
    const w14 = (i & 1) === 0 ? w12 : w11;
    if ((i & 1) === 1) {
      w11 = w13;
    } else {
      w12 = w13;
    }
    const w13_xor = w14 ^ x21[i];
    const w14_sub = w10 - pc;
    x21[i] = (w14_sub + w13_xor) & 0xff;
  }

  const c0 = x21[0];
  let hval = 0;
  if (0x30 <= c0 && c0 <= 0x39) {
    hval = c0 - 0x30;
  } else if (0x61 <= c0 && c0 <= 0x7a) {
    hval = c0 - 0x57;
  } else {
    return null;
  }

  const w9 = w22 - hval;
  if (w9 < 2) return null;

  const strA = x21.subarray(1, 1 + w9 - 1).toString('ascii');
  if (strA.length !== 32) return null;

  try {
    return Buffer.from(strA, 'hex');
  } catch (e) {
    return null;
  }
}

/**
 * AES-128-ECB 加密
 */
function aes128EcbEncrypt(key16, data) {
  const cipher = crypto.createCipheriv('aes-128-ecb', key16, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

/**
 * CENC-AES-CTR 解密 sample
 */
function decryptSample(key, nonce, cipher) {
  if (!cipher || cipher.length === 0) return Buffer.alloc(0);
  const nblocks = Math.ceil(cipher.length / 16);
  const full = Buffer.alloc(nblocks * 16);
  for (let k = 0; k < nblocks; k++) {
    nonce.copy(full, k * 16, 0, 8);
    full.writeBigUInt64BE(BigInt(k), k * 16 + 8);
  }
  const ks = aes128EcbEncrypt(key, full);
  const plain = Buffer.alloc(cipher.length);
  for (let i = 0; i < cipher.length; i++) {
    plain[i] = cipher[i] ^ ks[i];
  }
  return plain;
}

/**
 * MP4 Box 结构解析
 */
function parseBoxes(data, start, end, depth = 0) {
  // 伪造文件可以用 8 字节一层的极深嵌套耗尽调用栈；超过 32 层已不属于真实 MP4 结构。
  if (depth > 32) throw new Error('MP4 结构异常：box 嵌套层数过多');
  const boxes = [];
  let off = start;
  while (off + 8 <= end) {
    let size = data.readUInt32BE(off);
    const typ = data.subarray(off + 4, off + 8).toString('latin1');
    let hdr = 8;
    if (size === 1) {
      size = Number(data.readBigUInt64BE(off + 8));
      hdr = 16;
    } else if (size === 0) {
      size = end - off;
    }
    if (size < hdr || off + size > end) break;
    let children = null;
    if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'udta', 'meta'].includes(typ)) {
      children = parseBoxes(data, off + hdr, off + size, depth + 1);
    }
    boxes.push({ typ, off, size, hdr, children });
    off += size;
  }
  return boxes;
}

/**
 * 重建 moov box
 */
function rebuildMoov(data, moovOff, moovSize, top) {
  const moovBox = top.find(b => b.typ === 'moov');
  if (!moovBox) throw new Error('no moov box');

  function clone(box) {
    return {
      typ: box.typ,
      off: box.off,
      size: box.size,
      hdr: box.hdr,
      children: box.children ? box.children.map(clone) : null
    };
  }

  function prune(box) {
    if (!box.children) return box;
    const keep = [];
    for (const c of box.children) {
      if (['senc', 'saio', 'saiz', 'sgpd', 'sbgp'].includes(c.typ)) continue;
      keep.push(prune(c));
    }
    box.children = keep;
    return box;
  }

  const tree = prune(clone(moovBox));

  function* walkChildren(box) {
    for (const c of (box.children || [])) {
      yield c;
      for (const x of walkChildren(c)) yield x;
    }
  }

  const patches = {};
  for (const b of walkChildren(tree)) {
    if (b.typ === 'stsd') {
      const content = b.off + 8;
      const count = data.readUInt32BE(content + 4);
      let p = content + 8;
      const entries = [];
      for (let i = 0; i < count; i++) {
        let esize = data.readUInt32BE(p);
        const etyp = data.subarray(p + 4, p + 8).toString('latin1');
        if (etyp === 'encv' || etyp === 'enca') {
          const hdrSize = etyp === 'encv' ? 78 : 28;
          const children = parseBoxes(data, p + 8 + hdrSize, p + esize);
          let newType = 'mp4a';
          if (etyp === 'encv') {
            const sinf = children.find(child => child.typ === 'sinf');
            const frma = sinf && parseBoxes(data, sinf.off + sinf.hdr, sinf.off + sinf.size).find(child => child.typ === 'frma');
            const original = frma && frma.size === frma.hdr + 4
              ? data.toString('latin1', frma.off + frma.hdr, frma.off + frma.hdr + 4) : null;
            const avc = children.some(child => child.typ === 'avcC');
            const hevc = children.some(child => child.typ === 'hvcC');
            newType = original || (avc && !hevc ? 'avc1' : hevc && !avc ? 'hvc1' : null);
            if (!['avc1', 'avc3', 'hvc1', 'hev1'].includes(newType)
              || (newType.startsWith('avc') ? !avc || hevc : !hevc || avc)) {
              throw new Error('无法确定加密视频的原始编码（codec），请更换片源重试。');
            }
          }
          const entry = Buffer.alloc(8 + hdrSize);
          entry.writeUInt32BE(0, 0);
          entry.write(newType, 4, 4, 'latin1');
          data.copy(entry, 8, p + 8, p + 8 + hdrSize);

          const entryExtra = Buffer.concat(children.filter(child => child.typ !== 'sinf')
            .map(child => data.subarray(child.off, child.off + child.size)));
          const fullEntry = Buffer.concat([entry, entryExtra]);
          fullEntry.writeUInt32BE(fullEntry.length, 0);
          entries.push(fullEntry);
        } else {
          entries.push(data.subarray(p, p + esize));
        }
        p += esize;
      }
      const stsdHdr = Buffer.alloc(16);
      data.copy(stsdHdr, 0, b.off, content + 8);
      stsdHdr.writeUInt32BE(entries.length, 12);
      const fullStsd = Buffer.concat([stsdHdr, ...entries]);
      fullStsd.writeUInt32BE(fullStsd.length, 0);
      patches[b.off] = fullStsd;
    }
  }

  function serialize(box) {
    if (!box.children) {
      return patches[box.off] || data.subarray(box.off, box.off + box.size);
    }
    const body = Buffer.concat(box.children.map(serialize));
    const hdrb = Buffer.alloc(box.hdr);
    data.copy(hdrb, 0, box.off, box.off + box.hdr);
    if (box.hdr === 8) {
      hdrb.writeUInt32BE(8 + body.length, 0);
    } else {
      hdrb.writeUInt32BE(1, 0);
      hdrb.writeBigUInt64BE(BigInt(16 + body.length), 8);
    }
    return Buffer.concat([hdrb, body]);
  }

  const first = serialize(tree);
  const delta = moovSize - first.length;

  for (const b of walkChildren(tree)) {
    if (b.typ === 'stco') {
      // 计数来自文件，按 box 长度裁剪后再遍历，避免伪造条目数导致超长循环。
      const maxEntries = Math.max(0, Math.floor((b.size - 16) / 4));
      const nc = Math.min(data.readUInt32BE(b.off + 12), maxEntries);
      for (let i = 0; i < nc; i++) {
        const v = data.readUInt32BE(b.off + 16 + i * 4);
        if (v >= delta) {
          data.writeUInt32BE(v - delta, b.off + 16 + i * 4);
        }
      }
    }
  }

  return serialize(tree);
}

/**
 * 纯 JS 解密链的能力边界检查。
 *
 * decryptMp4Buffer 只覆盖 cenc 方案 + 显式 senc + 每样本 8 字节 IV + 无 subsample +
 * 32 位 chunk offset。超出这些假设时它不会抛错，而是跳过解密或按错误步长读 IV，
 * 产出一个「看似成功」的坏文件。所以只能在断言成立时把片源交给它，否则必须用 FFmpeg。
 *
 * @returns {{ok: boolean, reason: string}} ok 为 true 时才可安全使用 decryptMp4Buffer。
 */
function cencCompatibility(data) {
  try {
    if (!Buffer.isBuffer(data) || data.length < 32) return { ok: false, reason: '不是有效的 MP4 数据' };
    const moov = parseBoxes(data, 0, data.length).find(b => b.typ === 'moov');
    if (!moov) return { ok: false, reason: '缺少 moov' };
    const stbls = [];
    (function walk(list) {
      for (const b of list || []) {
        if (b.typ === 'stbl') stbls.push(b);
        if (b.children) walk(b.children);
      }
    })([moov]);
    if (!stbls.length) return { ok: false, reason: '缺少采样表' };

    let protectedTracks = 0;
    for (const stbl of stbls) {
      const kids = stbl.children || [];
      if (kids.some(b => b.typ === 'co64')) return { ok: false, reason: '使用 64 位块偏移' };
      const stsd = kids.find(b => b.typ === 'stsd');
      if (!stsd || stsd.size < 24) continue;
      if (!data.readUInt32BE(stsd.off + 12)) continue;
      const entry = stsd.off + 16;
      const entrySize = data.readUInt32BE(entry);
      const entryType = data.subarray(entry + 4, entry + 8).toString('latin1');
      if (entryType !== 'encv' && entryType !== 'enca') continue;
      protectedTracks++;

      // 8 字节 box 头之后是 78 字节 VisualSampleEntry / 28 字节 AudioSampleEntry（已按真实片源核对）。
      const innerStart = entry + 8 + (entryType === 'encv' ? 78 : 28);
      const innerEnd = entry + entrySize;
      if (innerEnd > stsd.off + stsd.size || innerStart >= innerEnd) return { ok: false, reason: '样本描述异常' };

      const sinf = parseBoxes(data, innerStart, innerEnd).find(b => b.typ === 'sinf');
      if (sinf) {
        const sinfKids = parseBoxes(data, sinf.off + sinf.hdr, sinf.off + sinf.size);
        const schm = sinfKids.find(b => b.typ === 'schm');
        if (schm && schm.size >= schm.hdr + 8) {
          const scheme = data.subarray(schm.off + schm.hdr + 4, schm.off + schm.hdr + 8).toString('latin1');
          if (scheme !== 'cenc') return { ok: false, reason: `加密方案 ${scheme} 不受支持` };
        }
        const schi = sinfKids.find(b => b.typ === 'schi');
        if (schi) {
          const tenc = parseBoxes(data, schi.off + schi.hdr, schi.off + schi.size).find(b => b.typ === 'tenc');
          // tenc v0：8 头 + 4 版本/标志 + 1 reserved + 1 crypt/skip + 1 isProtected + 1 ivSize
          if (tenc && tenc.off + 16 <= data.length && data.readUInt8(tenc.off + 8) === 0) {
            const ivSize = data.readUInt8(tenc.off + 15);
            if (ivSize !== 8) return { ok: false, reason: `每样本 IV 为 ${ivSize} 字节` };
          }
        }
      }

      const senc = kids.find(b => b.typ === 'senc');
      if (!senc) return { ok: false, reason: '缺少 senc（仅 saiz/saio 布局）' };
      if (senc.size < 16) return { ok: false, reason: 'senc 结构异常' };
      if (data.readUIntBE(senc.off + 9, 3) & 1) return { ok: false, reason: 'senc 含 subsample 信息' };
      if (senc.size - 16 !== data.readUInt32BE(senc.off + 12) * 8) return { ok: false, reason: 'senc 条目长度与 IV 大小不符' };
    }
    if (!protectedTracks) return { ok: false, reason: '没有找到受保护的轨道' };
    return { ok: true, reason: '' };
  } catch (_) {
    return { ok: false, reason: '无法解析加密结构' };
  }
}

/**
 * 解密 CENC-AES-CTR 加密的 MP4（内存版）
 * 输入一个完整的加密 MP4 Buffer，返回解密并重建过 moov 的 Buffer。
 * 注意：会就地修改传入的 Buffer（调用方应独占它）。
 */
function decryptMp4Buffer(data, key) {
  const total = data.length;
  const top = parseBoxes(data, 0, total);
  const moov = top.find(b => b.typ === 'moov');
  if (!moov) throw new Error('no moov box found in MP4');

  function getBox(boxes, typ) {
    return (boxes || []).find(b => b.typ === typ);
  }

  function* walkBoxes(boxes) {
    for (const b of boxes) {
      if (b.children) {
        for (const x of walkBoxes(b.children)) yield x;
      }
      yield b;
    }
  }

  const stbls = Array.from(walkBoxes(top)).filter(b => b.typ === 'stbl');
  const trackInfo = [];
  /**
   * 表项计数来自不可信文件，必须按 box 剩余长度裁剪：
   * 否则伪造 `sample_count = 0xFFFFFFFF` 会让 new Array(n).fill() 直接耗尽内存。
   */
  const clampCount = (box, countFieldOffset, entryStartOffset, itemSize) => {
    const end = box.off + box.size;
    if (countFieldOffset + 4 > end || entryStartOffset > end) return 0;
    const declared = data.readUInt32BE(countFieldOffset);
    const limit = Math.floor((end - entryStartOffset) / itemSize);
    return Math.max(0, Math.min(declared, limit));
  };
  // 定长采样（sample_size != 0）没有表项可裁剪，按业务上限封顶：单集 300MB 远达不到 100 万样本。
  const MAX_SAMPLES = 1000000;
  for (const stbl of stbls) {
    const stsz = getBox(stbl.children, 'stsz');
    const stco = getBox(stbl.children, 'stco');
    const stsc = getBox(stbl.children, 'stsc');
    const senc = getBox(stbl.children, 'senc');
    if (!stsz || !stco || !stsc) continue;

    const ss = data.readUInt32BE(stsz.off + 12);
    const n = ss === 0
      ? clampCount(stsz, stsz.off + 16, stsz.off + 20, 4)
      : Math.min(data.readUInt32BE(stsz.off + 16), MAX_SAMPLES);
    let sizes = [];
    if (ss === 0) {
      for (let i = 0; i < n; i++) {
        sizes.push(data.readUInt32BE(stsz.off + 20 + i * 4));
      }
    } else {
      sizes = new Array(n).fill(ss);
    }

    const nc = clampCount(stco, stco.off + 12, stco.off + 16, 4);
    const chunkOffs = [];
    for (let i = 0; i < nc; i++) {
      chunkOffs.push(data.readUInt32BE(stco.off + 16 + i * 4));
    }

    const ns = clampCount(stsc, stsc.off + 12, stsc.off + 16, 12);
    const stscTab = [];
    for (let i = 0; i < ns; i++) {
      stscTab.push([
        data.readUInt32BE(stsc.off + 16 + i * 12),
        data.readUInt32BE(stsc.off + 20 + i * 12),
        data.readUInt32BE(stsc.off + 24 + i * 12),
      ]);
    }

    const ivs = [];
    if (senc) {
      const sc = clampCount(senc, senc.off + 12, senc.off + 16, 8);
      for (let i = 0; i < sc; i++) {
        ivs.push(data.subarray(senc.off + 16 + i * 8, senc.off + 24 + i * 8));
      }
    }

    const chunkSpc = {};
    for (let i = 0; i < stscTab.length; i++) {
      const fc = stscTab[i][0];
      const spc = stscTab[i][1];
      const nxt = (i + 1 < stscTab.length) ? stscTab[i + 1][0] : (nc + 1);
      // fc/nxt/spc 全部来自文件：不裁剪会构造出数十亿次循环或超大 chunkSpc 表。
      const from = Math.max(0, fc - 1), to = Math.min(nxt - 1, nc);
      for (let ci = from; ci < to; ci++) {
        chunkSpc[ci] = Math.min(spc, MAX_SAMPLES);
      }
    }

    const sampleOffs = [];
    let si = 0;
    for (let ci = 0; ci < nc && sampleOffs.length < MAX_SAMPLES; ci++) {
      let off = chunkOffs[ci];
      const spc = chunkSpc[ci] || 1;
      for (let s = 0; s < spc && sampleOffs.length < MAX_SAMPLES; s++) {
        if (si >= n) break;
        sampleOffs.push(off);
        off += sizes[si];
        si++;
      }
    }

    trackInfo.push({ sizes, offs: sampleOffs, ivs, stco });
  }

  for (const ti of trackInfo) {
    for (let i = 0; i < ti.offs.length; i++) {
      const off = ti.offs[i];
      const sz = ti.sizes[i];
      if (off + sz > total) continue;
      if (i < ti.ivs.length) {
        const nonce = ti.ivs[i].subarray(0, 8);
        const cipher = data.subarray(off, off + sz);
        const plain = decryptSample(key, nonce, cipher);
        plain.copy(data, off);
      }
    }
  }

  const newMoov = rebuildMoov(data, moov.off, moov.size, top);
  const out = [];
  let off = 0;
  while (off < total) {
    let size = data.readUInt32BE(off);
    const typ = data.subarray(off + 4, off + 8).toString('latin1');
    let hdr = 8;
    if (size === 1) {
      size = Number(data.readBigUInt64BE(off + 8));
      hdr = 16;
    } else if (size === 0) {
      size = total - off;
    }
    if (typ === 'moov') {
      out.push(newMoov);
    } else {
      out.push(data.subarray(off, off + size));
    }
    off += size;
  }

  return Buffer.concat(out);
}

/**
 * 解密 MP4 文件并保存
 */
function decryptMp4File(srcPath, dstPath, key) {
  const data = fs.readFileSync(srcPath);
  const finalBuf = decryptMp4Buffer(data, key);
  fs.writeFileSync(dstPath, finalBuf);
}

module.exports = {
  getPlaybackManager,
  playbackDiagnostics,
  resolveSeriesId,
  fetchEpisodeList,
  fetchEpisodeListFromWeb,
  fetchPlayUrlSingle,
  fetchPlayUrlFromWeb,
  deriveKey,
  cencCompatibility,
  decryptMp4File,
  decryptMp4Buffer,
  VIDEO_REFERER,
  UA,
  WEB_UA,
  WEB_REFERER,
  markWebMediaFailure,
};
