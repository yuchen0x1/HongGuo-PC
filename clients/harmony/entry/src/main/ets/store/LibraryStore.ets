// HongGuo HarmonyOS NEXT — 本地资料库（@ohos.data.preferences 保存 JSON）
// - 仅保存非敏感本地数据：收藏/追剧/管理、播放进度、共享设置、localActorId。
// - 读取时损坏/结构不符 → 回退为空资料库（仅内存运行或下次写入覆盖），不崩溃。
// - 绝不保存凭据：同步令牌、官方账号会话/Cookie、代理密码等敏感信息必须使用系统安全存储
//   （Asset Store Kit / KeyStore 等加密能力）；安全存储失败时按“不可用”处理并提示重新登录，
//   不得降级写入 preferences、文件或日志明文。当前脚手架尚未接入登录与同步，因此不写任何凭据。
// - HongGuo Sync 尚未接入：以下数据结构为 P10 同步预留的本地形态，不表示已同步。
// 状态：源码脚手架，未编译、未在 DevEco Studio / 真机 / 模拟器运行。

import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import {
  LibraryItem,
  normalizeProgress,
  normalizeSeries,
  normalizeSettings,
  PlaybackProgress,
  PlaybackIntent,
  Series,
  UserSettings
} from '../model/Models';

const STORE_NAME: string = 'hongguo_library_v1';
const STORE_KEY: string = 'state_json';
const LIBRARY_SCHEMA_VERSION: number = 1;
const MAX_RECENT: number = 12;

export interface PersistedLibrary {
  schemaVersion: number;
  localActorId: string;
  items: LibraryItem[];
  progress: PlaybackProgress[];
  settings: UserSettings;
}

function createEmptyState(): PersistedLibrary {
  const state: PersistedLibrary = {
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    localActorId: util.generateRandomUUID(false),
    items: [],
    progress: [],
    settings: new UserSettings()
  };
  return state;
}

function normalizeLibraryItem(raw: LibraryItem): LibraryItem {
  const item = new LibraryItem();
  item.seriesId = typeof raw.seriesId === 'string' ? raw.seriesId : '';
  item.title = typeof raw.title === 'string' ? raw.title : '';
  item.coverUrl = typeof raw.coverUrl === 'string' ? raw.coverUrl : '';
  item.favorite = raw.favorite === true;
  item.followed = raw.followed === true;
  item.managed = raw.managed === true;
  item.tombstone = raw.tombstone === true;
  item.updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;
  return item;
}

/** 解析持久化 JSON；任何解析失败/结构不符都回退为空状态（损坏回退），不抛出。 */
function parsePersisted(text: string): PersistedLibrary {
  try {
    const parsed = JSON.parse(text) as PersistedLibrary;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items) || !Array.isArray(parsed.progress)) {
      return createEmptyState();
    }
    const state = createEmptyState();
    if (typeof parsed.localActorId === 'string' && parsed.localActorId.length > 0) {
      state.localActorId = parsed.localActorId;
    }
    parsed.items.forEach((raw: LibraryItem) => {
      if (raw && typeof raw.seriesId === 'string' && raw.seriesId.length > 0) {
        state.items.push(normalizeLibraryItem(raw));
      }
    });
    parsed.progress.forEach((raw: PlaybackProgress) => {
      if (raw && typeof raw.seriesId === 'string' && raw.seriesId.length > 0
        && typeof raw.vid === 'string' && raw.vid.length > 0) {
        state.progress.push(normalizeProgress(raw));
      }
    });
    state.settings = normalizeSettings(parsed.settings);
    return state;
  } catch (err) {
    return createEmptyState();
  }
}

export class LibraryStore {
  private static instance: LibraryStore | undefined = undefined;

  private prefs: preferences.Preferences | undefined = undefined;
  private state: PersistedLibrary = createEmptyState();
  private initialized: boolean = false;
  private persistenceAvailable: boolean = false;
  // 写操作串行化：避免并发 put/flush 乱序覆盖。
  private writeChain: Promise<void> = Promise.resolve();

  static getInstance(): LibraryStore {
    if (!LibraryStore.instance) {
      LibraryStore.instance = new LibraryStore();
    }
    return LibraryStore.instance;
  }

  /** 在页面 aboutToAppear 中调用一次；重复调用无副作用。 */
  async init(context: common.Context): Promise<void> {
    if (this.initialized) {
      return;
    }
    this.initialized = true;
    try {
      this.prefs = await preferences.getPreferences(context, STORE_NAME);
      const raw = await this.prefs.get(STORE_KEY, '');
      this.persistenceAvailable = true;
      if (typeof raw === 'string' && raw.length > 0) {
        this.state = parsePersisted(raw);
      }
    } catch (err) {
      // 读取失败：回退空状态并标记不可持久化（仅内存运行），不崩溃、不写明文凭据。
      this.state = createEmptyState();
      this.persistenceAvailable = false;
    }
  }

  isReady(): boolean {
    return this.initialized;
  }

  isPersistenceAvailable(): boolean {
    return this.persistenceAvailable;
  }

  /** 非墓碑条目，按 updatedAt 倒序。 */
  getActiveItems(): LibraryItem[] {
    const result: LibraryItem[] = [];
    this.state.items.forEach((item: LibraryItem) => {
      if (!item.tombstone) {
        result.push(item);
      }
    });
    result.sort((a: LibraryItem, b: LibraryItem) => b.updatedAt - a.updatedAt);
    return result;
  }

  getFavoriteItems(): LibraryItem[] {
    return this.getActiveItems().filter((item: LibraryItem) => item.favorite);
  }

  getFollowedItems(): LibraryItem[] {
    return this.getActiveItems().filter((item: LibraryItem) => item.followed);
  }

  getManagedItems(): LibraryItem[] {
    return this.getActiveItems().filter((item: LibraryItem) => item.managed);
  }

  isFavorite(seriesId: string): boolean {
    const item = this.findItem(seriesId);
    return item !== undefined && !item.tombstone && item.favorite;
  }

  isFollowed(seriesId: string): boolean {
    const item = this.findItem(seriesId);
    return item !== undefined && !item.tombstone && item.followed;
  }

  toggleFavorite(series: Series): boolean {
    const next = !this.isFavorite(series.seriesId);
    this.mutateItem(series, (item: LibraryItem) => {
      item.favorite = next;
    });
    return next;
  }

  toggleFollowed(series: Series): boolean {
    const next = !this.isFollowed(series.seriesId);
    this.mutateItem(series, (item: LibraryItem) => {
      item.followed = next;
    });
    return next;
  }

  /** 记录剧集元信息（标题/封面），不改变收藏标记；不无条件刷新 updatedAt。 */
  rememberSeries(series: Series): void {
    const normalized = normalizeSeries(series);
    if (normalized.seriesId.length === 0) {
      return;
    }
    const existing = this.findItem(normalized.seriesId);
    if (!existing) {
      const created = new LibraryItem();
      created.seriesId = normalized.seriesId;
      created.title = normalized.title;
      created.coverUrl = normalized.coverUrl;
      this.state.items.push(created);
      this.persist();
      return;
    }
    let changed = false;
    if (normalized.title.length > 0 && existing.title !== normalized.title) {
      existing.title = normalized.title;
      changed = true;
    }
    if (normalized.coverUrl.length > 0 && existing.coverUrl !== normalized.coverUrl) {
      existing.coverUrl = normalized.coverUrl;
      changed = true;
    }
    if (changed) {
      existing.updatedAt = Date.now();
      this.persist();
    }
  }

  getProgress(seriesId: string, vid: string): PlaybackProgress | undefined {
    for (let i = 0; i < this.state.progress.length; i++) {
      const item = this.state.progress[i];
      if (item.seriesId === seriesId && item.vid === vid) {
        return item;
      }
    }
    return undefined;
  }

  getProgressList(seriesId: string): PlaybackProgress[] {
    const list = this.state.progress.filter((item: PlaybackProgress) => item.seriesId === seriesId);
    list.sort((a: PlaybackProgress, b: PlaybackProgress) => {
      const diff = a.vidIndex - b.vidIndex;
      return diff !== 0 ? diff : (a.vid < b.vid ? -1 : (a.vid > b.vid ? 1 : 0));
    });
    return list;
  }

  /** 最近观看（有进度或已完成），按 updatedAt 倒序，最多 limit 条。 */
  getRecentProgress(limit: number = MAX_RECENT): PlaybackProgress[] {
    const list = this.state.progress.filter((item: PlaybackProgress) => item.completed || item.positionSec > 0);
    list.sort((a: PlaybackProgress, b: PlaybackProgress) => b.updatedAt - a.updatedAt);
    return list.slice(0, Math.max(0, limit));
  }

  /** 保存进度（同集整体覆盖本地值；跨设备合并由 P10 同步规则负责）。 */
  saveProgress(progress: PlaybackProgress): void {
    const fixed = normalizeProgress(progress);
    if (fixed.seriesId.length === 0 || fixed.vid.length === 0) {
      return;
    }
    if (fixed.updatedBy.length === 0) {
      fixed.updatedBy = this.state.localActorId;
    }
    let replaced = false;
    for (let i = 0; i < this.state.progress.length; i++) {
      const item = this.state.progress[i];
      if (item.seriesId === fixed.seriesId && item.vid === fixed.vid) {
        this.state.progress[i] = fixed;
        replaced = true;
        break;
      }
    }
    if (!replaced) {
      this.state.progress.push(fixed);
    }
    this.persist();
  }

  /** 从头播放：写入新 resetGeneration 的 reset 记录并返回它。 */
  resetProgress(seriesId: string, vid: string, vidIndex: number, durationSec: number): PlaybackProgress {
    const existing = this.getProgress(seriesId, vid);
    const reset = new PlaybackProgress();
    reset.seriesId = seriesId;
    reset.vid = vid;
    reset.vidIndex = vidIndex;
    reset.positionSec = 0;
    reset.durationSec = Number.isFinite(durationSec) && durationSec > 0
      ? durationSec : (existing ? existing.durationSec : 0);
    reset.completed = false;
    reset.intent = PlaybackIntent.RESET;
    reset.resetGeneration = (existing ? existing.resetGeneration : 0) + 1;
    reset.updatedAt = Date.now();
    reset.updatedBy = this.state.localActorId;
    this.saveProgress(reset);
    return reset;
  }

  getSettings(): UserSettings {
    return this.state.settings;
  }

  /** 设置“自动下一集”（可同步白名单字段 playback.autoNext）。 */
  setAutoNext(value: boolean): void {
    if (this.state.settings.playback.autoNext !== value) {
      this.state.settings.playback.autoNext = value;
      this.persist();
    }
  }

  /** 设置主题偏好（可同步白名单字段 theme：system / light / dark）。 */
  setTheme(value: string): void {
    if (value !== 'system' && value !== 'light' && value !== 'dark') {
      return;
    }
    if (this.state.settings.theme !== value) {
      this.state.settings.theme = value;
      this.persist();
    }
  }

  // MARK: 私有

  private findItem(seriesId: string): LibraryItem | undefined {
    for (let i = 0; i < this.state.items.length; i++) {
      if (this.state.items[i].seriesId === seriesId) {
        return this.state.items[i];
      }
    }
    return undefined;
  }

  private mutateItem(series: Series, transform: (item: LibraryItem) => void): void {
    const normalized = normalizeSeries(series);
    if (normalized.seriesId.length === 0) {
      return;
    }
    let item = this.findItem(normalized.seriesId);
    if (!item) {
      item = new LibraryItem();
      item.seriesId = normalized.seriesId;
      this.state.items.push(item);
    }
    if (item.title.length === 0) {
      item.title = normalized.title;
    }
    if (item.coverUrl.length === 0) {
      item.coverUrl = normalized.coverUrl;
    }
    // 墓碑后的重新收藏按“重新添加”处理：清墓碑并写入新版本时间。
    if (item.tombstone) {
      item.tombstone = false;
    }
    transform(item);
    item.updatedAt = Date.now();
    this.persist();
  }

  private persist(): void {
    if (!this.persistenceAvailable || !this.prefs) {
      return;
    }
    const snapshot = JSON.stringify(this.state);
    const prefs = this.prefs;
    this.writeChain = this.writeChain.then(async () => {
      try {
        await prefs.put(STORE_KEY, snapshot);
        await prefs.flush();
      } catch (err) {
        // 写入失败不崩溃：保留内存状态，下次变更再试；不降级到明文凭据或其他公开目录。
      }
    });
  }
}
