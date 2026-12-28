// HongGuo HarmonyOS NEXT — /api 内容访问层（@ohos.net.http）
// - 所有响应按 { ok, data } / { ok:false, error } 信封解析（服务端契约见 CONTRACTS §5）。
// - 返回 Result<T> 包装（success/failure + RepositoryError），不抛出异常；错误文案只使用固定中文通用提示
//   或经脱敏的服务端 message（剥离 URL/签名参数），绝不把请求 URL、查询参数或播放签名地址写入错误文案或日志。
// - 播放地址（PlayData.sources[].url）只允许在内存中交给播放器，不落盘、不打印。
// 状态：源码脚手架，未编译、未在 DevEco Studio / 真机 / 模拟器运行；未连接真实服务端验证。

import { http } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { Episode, normalizeEpisode, normalizeSeries, Series } from '../model/Models';

export const DEFAULT_BASE_URL: string = 'http://127.0.0.1:8787';

export enum RepositoryErrorCode {
  INVALID_BASE_URL = 'INVALID_BASE_URL',
  NETWORK = 'NETWORK_ERROR',
  TIMEOUT = 'TIMEOUT',
  INVALID_RESPONSE = 'INVALID_RESPONSE',
  SERVER = 'SERVER_ERROR'
}

export class RepositoryError {
  code: RepositoryErrorCode;
  /** 已脱敏、可直接展示的通用中文文案（不含 URL/查询参数）。 */
  message: string;

  constructor(code: RepositoryErrorCode, message: string) {
    this.code = code;
    this.message = message;
  }
}

/** Result 风格包装：成功携带 data，失败携带 RepositoryError。 */
export class Result<T> {
  readonly ok: boolean;
  readonly data: T | undefined;
  readonly error: RepositoryError | undefined;

  private constructor(ok: boolean, data: T | undefined, error: RepositoryError | undefined) {
    this.ok = ok;
    this.data = data;
    this.error = error;
  }

  static success<T>(data: T): Result<T> {
    return new Result<T>(true, data, undefined);
  }

  static failure<T>(error: RepositoryError): Result<T> {
    return new Result<T>(false, undefined, error);
  }
}

// MARK: - 输出模型（归一化后）

export class HomeSectionData {
  id: string = '';
  title: string = '';
  items: Series[] = [];
}

export class HomeData {
  sections: HomeSectionData[] = [];
}

export class SearchData {
  items: Series[] = [];
  page: number = 1;
  pageSize: number = 20;
  hasMore: boolean = false;
}

export class SeriesDetailData {
  series: Series = new Series();
  episodes: Episode[] = [];
}

/** 播放线路。url 为带签名/时效的地址：仅用于播放器，不写入错误文案、日志或本地存储。 */
export class PlaySource {
  url: string = '';
  type: string = 'other';
  quality: string = 'auto';
  label: string = '';
}

export class PlayData {
  seriesId: string = '';
  vid: string = '';
  sources: PlaySource[] = [];
  /** 0 表示服务端未提供过期时间。 */
  expiresAt: number = 0;
}

// MARK: - 原始 JSON 形状（服务端返回，字段可能缺失）

interface RawApiError {
  code?: string;
  message?: string;
  retryable?: boolean;
}

interface RawEnvelope<T> {
  ok?: boolean;
  data?: T;
  error?: RawApiError;
}

interface RawHomeSection {
  id?: string;
  title?: string;
  items?: Series[];
}

interface RawHomeData {
  sections?: RawHomeSection[];
}

interface RawSearchData {
  items?: Series[];
  page?: number;
  pageSize?: number;
  hasMore?: boolean;
}

interface RawSeriesDetailData {
  series?: Series;
  episodes?: Episode[];
}

interface RawPlaySource {
  url?: string;
  type?: string;
  quality?: string;
  label?: string;
}

interface RawPlayData {
  seriesId?: string;
  vid?: string;
  sources?: RawPlaySource[];
  expiresAt?: number;
}

// MARK: - 工具

function stripUrls(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, '[链接已隐藏]').replace(/\s+/g, ' ').trim();
}

function sanitizeMessage(raw: string, fallback: string): string {
  if (raw.length === 0) {
    return fallback;
  }
  const cleaned = stripUrls(raw);
  if (cleaned.length === 0) {
    return fallback;
  }
  return cleaned.length > 240 ? cleaned.slice(0, 240) : cleaned;
}

function messageForCode(code: string): string {
  if (code === 'CANCELLED') { return '请求已取消'; }
  if (code === 'VALIDATION_ERROR') { return '请求参数无效'; }
  if (code === 'NOT_FOUND') { return '请求的内容不存在'; }
  if (code === 'CONFLICT') { return '数据存在冲突'; }
  if (code === 'NETWORK_ERROR') { return '网络连接失败，请检查网络后重试'; }
  if (code === 'TIMEOUT') { return '请求超时，请稍后重试'; }
  if (code === 'UPSTREAM_ERROR') { return '上游服务暂时不可用'; }
  if (code === 'AUTH_REQUIRED') { return '需要登录后继续'; }
  if (code === 'PERMISSION_DENIED') { return '没有执行该操作的权限'; }
  if (code === 'RATE_LIMITED') { return '请求过于频繁，请稍后重试'; }
  if (code === 'UNSUPPORTED') { return '当前平台不支持该功能'; }
  if (code === 'QUALITY_UNAVAILABLE') { return '所选清晰度暂不可用'; }
  return '操作失败，请稍后重试';
}

function messageForHttpStatus(status: number): string {
  if (status === 401) { return '需要登录后继续'; }
  if (status === 403) { return '没有执行该操作的权限'; }
  if (status === 404) { return '请求的内容不存在'; }
  if (status === 429) { return '请求过于频繁，请稍后重试'; }
  if (status >= 500) { return '服务暂时不可用，请稍后重试'; }
  return '请求失败，请稍后重试';
}

/** 规范化服务端地址：去掉末尾斜杠；只接受 http/https 前缀，否则回退默认本地地址。 */
function normalizeBaseUrl(raw: string): string {
  let value = raw.trim();
  while (value.endsWith('/')) {
    value = value.slice(0, value.length - 1);
  }
  if (value.startsWith('https://') || value.startsWith('http://')) {
    return value;
  }
  return DEFAULT_BASE_URL;
}

// MARK: - 仓储

export class ContentRepository {
  private baseUrl: string = DEFAULT_BASE_URL;
  private headers: Record<string, string> = { 'Accept': 'application/json' };

  constructor(baseUrl: string = DEFAULT_BASE_URL) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  /** 修改服务端地址（设备本地配置，非同步字段）；返回是否被接受。 */
  setBaseUrl(baseUrl: string): boolean {
    const trimmed = baseUrl.trim();
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
      return false;
    }
    this.baseUrl = normalizeBaseUrl(trimmed);
    return true;
  }

  /** GET /api/catalog/home */
  async home(): Promise<Result<HomeData>> {
    const response = await this.request('/api/catalog/home', '');
    if (!response.ok || response.data === undefined) {
      return Result.failure<HomeData>(response.error ?? new RepositoryError(RepositoryErrorCode.INVALID_RESPONSE, '加载失败，请稍后重试'));
    }
    const raw = response.data as RawHomeData;
    const out = new HomeData();
    if (raw && Array.isArray(raw.sections)) {
      raw.sections.forEach((rawSection: RawHomeSection) => {
        if (!rawSection || typeof rawSection !== 'object') {
          return;
        }
        const section = new HomeSectionData();
        section.id = typeof rawSection.id === 'string' ? rawSection.id : '';
        section.title = typeof rawSection.title === 'string' ? rawSection.title : '';
        const items: Series[] = [];
        if (Array.isArray(rawSection.items)) {
          rawSection.items.forEach((rawItem: Series) => {
            items.push(normalizeSeries(rawItem));
          });
        }
        section.items = items;
        out.sections.push(section);
      });
    }
    return Result.success<HomeData>(out);
  }

  /** GET /api/search?q=<kw>&page=<n> */
  async search(keyword: string, page: number = 1): Promise<Result<SearchData>> {
    const trimmed = keyword.trim();
    const safePage = page >= 1 ? Math.floor(page) : 1;
    const query = `?q=${encodeURIComponent(trimmed)}&page=${safePage}`;
    const response = await this.request('/api/search', query);
    if (!response.ok || response.data === undefined) {
      return Result.failure<SearchData>(response.error ?? new RepositoryError(RepositoryErrorCode.INVALID_RESPONSE, '搜索失败，请稍后重试'));
    }
    const raw = response.data as RawSearchData;
    const out = new SearchData();
    out.items = [];
    out.page = 1;
    out.pageSize = 20;
    out.hasMore = false;
    if (raw) {
      if (Array.isArray(raw.items)) {
        raw.items.forEach((rawItem: Series) => {
          out.items.push(normalizeSeries(rawItem));
        });
      }
      if (typeof raw.page === 'number' && Number.isFinite(raw.page)) {
        out.page = raw.page;
      }
      if (typeof raw.pageSize === 'number' && Number.isFinite(raw.pageSize)) {
        out.pageSize = raw.pageSize;
      }
      out.hasMore = raw.hasMore === true;
    }
    return Result.success<SearchData>(out);
  }

  /** GET /api/series/:id */
  async series(seriesId: string): Promise<Result<SeriesDetailData>> {
    const path = `/api/series/${encodeURIComponent(seriesId)}`;
    const response = await this.request(path, '');
    if (!response.ok || response.data === undefined) {
      return Result.failure<SeriesDetailData>(response.error ?? new RepositoryError(RepositoryErrorCode.INVALID_RESPONSE, '加载失败，请稍后重试'));
    }
    const raw = response.data as RawSeriesDetailData;
    const out = new SeriesDetailData();
    out.series = raw && raw.series ? normalizeSeries(raw.series) : new Series();
    const episodes: Episode[] = [];
    if (raw && Array.isArray(raw.episodes)) {
      raw.episodes.forEach((rawEpisode: Episode) => {
        episodes.push(normalizeEpisode(rawEpisode));
      });
    }
    out.episodes = episodes;
    return Result.success<SeriesDetailData>(out);
  }

  /** GET /api/series/:id/play?vid=<vid>&quality=<quality> */
  async play(seriesId: string, vid: string, quality: string = 'auto'): Promise<Result<PlayData>> {
    const path = `/api/series/${encodeURIComponent(seriesId)}/play`;
    const query = `?vid=${encodeURIComponent(vid)}&quality=${encodeURIComponent(quality)}`;
    const response = await this.request(path, query);
    if (!response.ok || response.data === undefined) {
      return Result.failure<PlayData>(response.error ?? new RepositoryError(RepositoryErrorCode.INVALID_RESPONSE, '获取播放地址失败，请稍后重试'));
    }
    const raw = response.data as RawPlayData;
    const out = new PlayData();
    if (raw) {
      out.seriesId = typeof raw.seriesId === 'string' ? raw.seriesId : seriesId;
      out.vid = typeof raw.vid === 'string' ? raw.vid : vid;
      if (typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt)) {
        out.expiresAt = raw.expiresAt;
      }
      if (Array.isArray(raw.sources)) {
        raw.sources.forEach((rawSource: RawPlaySource) => {
          if (!rawSource || typeof rawSource !== 'object') {
            return;
          }
          const source = new PlaySource();
          source.url = typeof rawSource.url === 'string' ? rawSource.url : '';
          source.type = typeof rawSource.type === 'string' ? rawSource.type : 'other';
          source.quality = typeof rawSource.quality === 'string' ? rawSource.quality : 'auto';
          source.label = typeof rawSource.label === 'string' ? rawSource.label : '';
          out.sources.push(source);
        });
      }
    }
    return Result.success<PlayData>(out);
  }

  // MARK: 私有

  /**
   * 发起 GET 请求并解析信封。成功返回 data（原始 JSON 对象）；失败返回脱敏后的 RepositoryError。
   * 注意：不在这里输出任何日志（避免把 URL/查询参数写入日志）。
   */
  private async request(path: string, query: string): Promise<Result<Object>> {
    const url = `${this.baseUrl}${path}${query}`;
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      return Result.failure<Object>(new RepositoryError(RepositoryErrorCode.INVALID_BASE_URL, '服务器地址无效，请在设置中检查'));
    }
    const httpRequest = http.createHttp();
    try {
      const options: http.HttpRequestOptions = {
        method: http.RequestMethod.GET,
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 10000,
        readTimeout: 15000,
        header: this.headers
      };
      const response = await httpRequest.request(url, options);
      const statusCode: number = response.responseCode as number;
      const bodyText: string = typeof response.result === 'string' ? response.result as string : '';

      let envelope: RawEnvelope<Object> | undefined = undefined;
      try {
        envelope = JSON.parse(bodyText) as RawEnvelope<Object>;
      } catch (parseErr) {
        envelope = undefined;
      }

      if (envelope && typeof envelope === 'object') {
        if (envelope.ok === true && envelope.data !== undefined && envelope.data !== null) {
          return Result.success<Object>(envelope.data);
        }
        if (envelope.ok === false) {
          const code: string = envelope.error && typeof envelope.error.code === 'string'
            ? envelope.error.code : 'INTERNAL';
          const fallback = messageForCode(code);
          const serverMessage: string = envelope.error && typeof envelope.error.message === 'string'
            ? envelope.error.message : '';
          return Result.failure<Object>(new RepositoryError(RepositoryErrorCode.SERVER, sanitizeMessage(serverMessage, fallback)));
        }
      }

      if (statusCode >= 200 && statusCode < 300) {
        return Result.failure<Object>(new RepositoryError(RepositoryErrorCode.INVALID_RESPONSE, '服务器返回了无法识别的内容'));
      }
      return Result.failure<Object>(new RepositoryError(RepositoryErrorCode.SERVER, messageForHttpStatus(statusCode)));
    } catch (err) {
      // 不向 UI 透传底层错误文本（可能包含完整 URL / 查询参数 / 签名地址）。
      const businessError = err as BusinessError;
      if (businessError && businessError.code === 2300028) {
        return Result.failure<Object>(new RepositoryError(RepositoryErrorCode.TIMEOUT, '请求超时，请稍后重试'));
      }
      return Result.failure<Object>(new RepositoryError(RepositoryErrorCode.NETWORK, '网络连接失败，请检查网络后重试'));
    } finally {
      httpRequest.destroy();
    }
  }
}

/** 全局共享仓储（服务器地址可在“设置”页修改）。 */
export const contentRepository: ContentRepository = new ContentRepository();
