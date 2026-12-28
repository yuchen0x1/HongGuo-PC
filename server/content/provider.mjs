// 服务端内容 provider 入口。
// provider 契约（server/app.mjs 通过它取内容，测试可注入 fake provider）：
//   {
//     name: string,
//     capabilities: { search: boolean, catalog: boolean, playback: boolean },
//     home({ signal })                      -> AppResult<{ sections: [{ id, title, items: Series[] }] }>
//     search({ query, page, signal })       -> AppResult<{ items: Series[], page, pageSize, hasMore }>
//     series({ seriesId, signal })          -> AppResult<{ series: Series, episodes: Episode[] }>
//     play({ seriesId, vid, quality, signal }) -> AppResult<{ seriesId, vid, sources: [{ url, type, quality, label? }] }>
//   }
// 所有方法都返回 src/core/result.mjs 的 AppResult 信封；provider 自己捕获上游异常。
export { createUpstreamProvider, DEFAULT_TIMEOUTS } from './upstream-provider.mjs';
export { createUpstreamProvider as default } from './upstream-provider.mjs';

export const PROVIDER_CAPABILITY_KEYS = Object.freeze(['search', 'catalog', 'playback']);
