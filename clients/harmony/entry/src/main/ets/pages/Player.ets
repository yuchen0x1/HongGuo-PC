// HongGuo HarmonyOS NEXT — 播放页（ArkUI Video 组件骨架）
// - 数据：GET /api/series/:id（分集）+ GET /api/series/:id/play（播放线路，仅内存使用，不打印/不落盘）。
// - 只接受 HLS / MP4 且为 http/https 的线路；其它类型或播放错误给出明确中文提示，不回显原始错误信息（可能含 URL）。
// - 进度：播放中每 5 秒写 sample；暂停写 sample；播完写 completed；从头播放写 intent=reset、resetGeneration+1。
// - 续播：resumePosition(progress, episode duration)；切集：pickNextEpisode / pickPreviousEpisode。
// - TODO(后端起播能力)：当前直接消费服务端 /api 返回的 sources；起播探测、转码、多线路回退、DRM 等由服务端/后续接入，
//   本脚手架不实现也不宣称具备。
// - 后台播放/长时任务（backgroundTaskManager）与画中画未实现；KEEP_BACKGROUND_RUNNING 权限仅为预留。
// - 本页使用 ArkUI Video 组件（内部对应系统媒体播放能力）；如需更细粒度控制可改用 @ohos.multimedia.media 的 AVPlayer，
//   当前选择 Video 以保持脚手架最小可读，需在 DevEco 实测事件单位（毫秒）与 HLS/编码支持。
// 状态：源码脚手架，未编译、未在 DevEco Studio / 真机 / 模拟器运行。

import { router } from '@kit.ArkUI';
import { Episode, PlaybackIntent, PlaybackProgress, PlayerParams } from '../model/Models';
import { contentRepository, PlaySource } from '../services/ContentRepository';
import { LibraryStore } from '../store/LibraryStore';
import {
  formatDuration,
  orderByVidIndex,
  pickNextEpisode,
  pickPreviousEpisode,
  resumePosition
} from '../model/PlaybackRules';
import {
  COLOR_BORDER,
  COLOR_BRAND_RED,
  COLOR_CANVAS,
  COLOR_SIDEBAR,
  COLOR_STAGE,
  COLOR_SUCCESS,
  COLOR_SURFACE,
  COLOR_TEXT_MUTED,
  COLOR_TEXT_PRIMARY,
  COLOR_TEXT_SECONDARY,
  LoadPhase,
  SPACE_L,
  SPACE_M,
  SPACE_S,
  SPACE_XL
} from '../common/Theme';

@Entry
@Component
struct Player {
  @State phase: LoadPhase = LoadPhase.IDLE;
  @State videoSrc: string = '';
  @State errorMessage: string = '';
  @State unsupported: boolean = false;
  @State currentTitle: string = '';
  @State isPlaying: boolean = false;
  @State finished: boolean = false;
  @State positionSec: number = 0;
  @State durationSec: number = 0;
  @State nextLabel: string = '';
  @State previousLabel: string = '';
  @State hasNext: boolean = false;
  @State hasPrevious: boolean = false;
  @State canRetry: boolean = false;

  private controller: VideoController = new VideoController();
  private libraryStore: LibraryStore = LibraryStore.getInstance();
  private seriesId: string = '';
  private seriesTitle: string = '';
  private vid: string = '';
  private episodes: Episode[] = [];
  private pendingResumeSec: number = 0;
  private lastSavedSec: number = 0;
  private ready: boolean = false;

  aboutToAppear(): void {
    const rawParams = router.getParams();
    const params = rawParams as PlayerParams | undefined;
    if (params && typeof params.seriesId === 'string' && params.seriesId.length > 0
      && typeof params.vid === 'string' && params.vid.length > 0) {
      this.seriesId = params.seriesId;
      this.vid = params.vid;
      this.load();
    } else {
      this.phase = LoadPhase.ERROR;
      this.errorMessage = '缺少播放参数，无法开始播放';
    }
  }

  aboutToDisappear(): void {
    // 离开页面：保存一次当前采样进度并暂停。
    if (this.ready && !this.finished) {
      this.saveSampleProgress(this.positionSec);
    }
    try {
      this.controller.pause();
    } catch (err) {
      // 播放器可能尚未就绪，忽略
    }
  }

  // MARK: - 加载

  private async load(): Promise<void> {
    this.phase = LoadPhase.LOADING;
    this.setErrorMessage('');
    this.canRetry = false;
    const detail = await contentRepository.series(this.seriesId);
    if (!detail.ok || detail.data === undefined) {
      this.failWith(detail.error ? detail.error.message : '加载剧集失败，请稍后重试', true);
      return;
    }
    this.episodes = orderByVidIndex(detail.data.episodes);
    this.seriesTitle = detail.data.series.title.length > 0 ? detail.data.series.title : '剧集';
    if (this.vid.length === 0 && this.episodes.length > 0) {
      this.vid = this.episodes[0].vid;
    }
    await this.loadCurrentEpisode();
  }

  private async loadCurrentEpisode(): Promise<void> {
    this.phase = LoadPhase.LOADING;
    this.setErrorMessage('');
    this.canRetry = false;
    this.unsupported = false;
    this.finished = false;
    this.ready = false;
    this.isPlaying = false;
    this.videoSrc = '';
    this.positionSec = 0;
    this.durationSec = 0;
    this.updateTitles();

    const quality = this.libraryStore.getSettings().playback.defaultQuality;
    const result = await contentRepository.play(this.seriesId, this.vid, quality);
    if (!result.ok || result.data === undefined) {
      this.failWith(result.error ? result.error.message : '获取播放地址失败，请稍后重试', true);
      return;
    }

    // 只选择 HLS 优先、其次 MP4 的 http/https 线路；其它类型（other / ByteVC2 等未验证编码）不猜测支持。
    let chosen: PlaySource | undefined = undefined;
    for (let i = 0; i < result.data.sources.length; i++) {
      const source = result.data.sources[i];
      const type = source.type.toLowerCase();
      const isHttp = source.url.startsWith('https://') || source.url.startsWith('http://');
      if (!isHttp || (type !== 'hls' && type !== 'mp4')) {
        continue;
      }
      if (type === 'hls') {
        chosen = source;
        break;
      }
      if (!chosen) {
        chosen = source;
      }
    }
    if (!chosen || chosen.url.length === 0) {
      this.unsupported = true;
      this.phase = LoadPhase.ERROR;
      this.errorMessage = '当前线路没有 HarmonyOS 可播放的格式（需要 HLS 或 MP4 线路），或地址不是 http/https。';
      return;
    }

    const existing = this.libraryStore.getProgress(this.seriesId, this.vid);
    const episode = this.episodeFor(this.vid);
    const hint = episode && episode.durationSec > 0 ? episode.durationSec : undefined;
    this.pendingResumeSec = resumePosition(existing, hint);
    this.lastSavedSec = this.pendingResumeSec;

    // 播放地址只交给 Video 组件；不打印日志、不写入 LibraryStore、不进入错误文案。
    this.videoSrc = chosen.url;
  }

  private retry(): void {
    if (this.episodes.length === 0) {
      this.load();
    } else {
      this.loadCurrentEpisode();
    }
  }

  private failWith(message: string, canRetry: boolean): void {
    this.phase = LoadPhase.ERROR;
    this.errorMessage = message;
    this.canRetry = canRetry;
    this.ready = false;
  }

  private setErrorMessage(message: string): void {
    this.errorMessage = message;
  }

  // MARK: - 播放事件

  private handlePrepared(durationMs: number): void {
    this.ready = true;
    this.finished = false;
    this.phase = LoadPhase.READY;
    // 事件时长按毫秒换算为秒；需在 DevEco 实测确认。
    const seconds = durationMs > 0 ? durationMs / 1000 : 0;
    if (seconds > 0) {
      this.durationSec = seconds;
    }
    // 续播：准备完成后跳到 resumePosition；无续播则从头开始。
    if (this.pendingResumeSec > 0) {
      this.positionSec = this.pendingResumeSec;
      this.controller.setCurrentTime(this.pendingResumeSec);
      this.lastSavedSec = this.pendingResumeSec;
    } else {
      this.positionSec = 0;
      this.lastSavedSec = 0;
    }
    this.controller.start();
  }

  private handleStart(): void {
    this.isPlaying = true;
    this.ready = true;
    if (this.phase !== LoadPhase.READY) {
      this.phase = LoadPhase.READY;
    }
  }

  private handlePause(): void {
    this.isPlaying = false;
    if (this.ready && !this.finished) {
      this.saveSampleProgress(this.positionSec);
    }
  }

  private handleUpdate(timeMs: number): void {
    if (!this.ready || this.finished) {
      return;
    }
    const seconds = timeMs > 0 ? timeMs / 1000 : 0;
    if (!Number.isFinite(seconds)) {
      return;
    }
    this.positionSec = seconds;
    // 每 5 秒写一次 sample 进度。
    if (seconds - this.lastSavedSec >= 5) {
      this.lastSavedSec = seconds;
      this.saveSampleProgress(seconds);
    }
  }

  private handleFinish(): void {
    this.isPlaying = false;
    this.finished = true;
    const finalPosition = this.durationSec > 0 ? this.durationSec : this.positionSec;
    this.positionSec = finalPosition;
    this.saveCompleted(finalPosition);
    // 尊重“自动下一集”偏好；关闭时停在结尾（由用户手动选集）。
    const autoNext = this.libraryStore.getSettings().playback.autoNext;
    const next = pickNextEpisode(this.episodes, this.vid, autoNext);
    if (next) {
      this.switchTo(next.vid, false);
    }
  }

  private handleError(): void {
    // 不使用事件里的 errorMessage（可能包含地址等细节）；仅给出通用中文提示。
    this.ready = false;
    this.isPlaying = false;
    this.failWith('视频无法播放：格式可能不受当前设备支持，或线路暂时不可用。', true);
  }

  // MARK: - 控制

  private togglePlayPause(): void {
    if (!this.ready) {
      return;
    }
    if (this.isPlaying) {
      this.controller.pause();
      return;
    }
    if (this.finished) {
      this.replayFromStart();
      return;
    }
    this.controller.start();
  }

  /** 从头播放当前集：写 reset 进度（新 resetGeneration）并从 0 秒开始。 */
  private replayFromStart(): void {
    const episode = this.episodeFor(this.vid);
    const vidIndex = episode ? episode.vidIndex : 0;
    this.libraryStore.resetProgress(this.seriesId, this.vid, vidIndex, this.durationSec);
    this.pendingResumeSec = 0;
    this.positionSec = 0;
    this.lastSavedSec = 0;
    this.finished = false;
    this.controller.setCurrentTime(0);
    this.controller.start();
  }

  private playNext(): void {
    const next = pickNextEpisode(this.episodes, this.vid, true);
    if (next) {
      this.switchTo(next.vid, true);
    }
  }

  private playPrevious(): void {
    const previous = pickPreviousEpisode(this.episodes, this.vid);
    if (previous) {
      this.switchTo(previous.vid, true);
    }
  }

  private switchTo(vid: string, saveCurrent: boolean): void {
    if (saveCurrent && this.ready && !this.finished) {
      this.saveSampleProgress(this.positionSec);
    }
    try {
      this.controller.stop();
    } catch (err) {
      // 忽略停止失败（可能尚未开始播放）
    }
    this.vid = vid;
    this.loadCurrentEpisode();
  }

  // MARK: - 进度保存

  private episodeFor(vid: string): Episode | undefined {
    for (let i = 0; i < this.episodes.length; i++) {
      if (this.episodes[i].vid === vid) {
        return this.episodes[i];
      }
    }
    return undefined;
  }

  private buildProgress(completed: boolean, intent: PlaybackIntent, position: number): PlaybackProgress {
    const episode = this.episodeFor(this.vid);
    const existing = this.libraryStore.getProgress(this.seriesId, this.vid);
    const progress = new PlaybackProgress();
    progress.seriesId = this.seriesId;
    progress.vid = this.vid;
    progress.vidIndex = episode ? episode.vidIndex : 0;
    progress.durationSec = this.durationSec > 0 ? this.durationSec : (existing ? existing.durationSec : 0);
    progress.positionSec = completed ? Math.max(progress.durationSec, position) : Math.max(0, position);
    progress.completed = completed;
    progress.intent = intent;
    progress.resetGeneration = existing ? existing.resetGeneration : 0;
    progress.updatedAt = Date.now();
    progress.updatedBy = '';
    return progress;
  }

  private saveSampleProgress(position: number): void {
    if (this.finished) {
      return;
    }
    this.libraryStore.saveProgress(this.buildProgress(false, PlaybackIntent.SAMPLE, position));
  }

  private saveCompleted(position: number): void {
    this.libraryStore.saveProgress(this.buildProgress(true, PlaybackIntent.EXPLICIT, position));
  }

  private updateTitles(): void {
    const episode = this.episodeFor(this.vid);
    if (episode) {
      const indexPart = episode.vidIndex > 0 ? `第 ${episode.vidIndex} 集` : '';
      const parts: string[] = [];
      if (this.seriesTitle.length > 0) { parts.push(this.seriesTitle); }
      if (indexPart.length > 0) { parts.push(indexPart); }
      if (episode.title.length > 0) { parts.push(episode.title); }
      this.currentTitle = parts.length > 0 ? parts.join(' · ') : '播放';
    } else {
      this.currentTitle = this.seriesTitle.length > 0 ? this.seriesTitle : '播放';
    }
    const next = pickNextEpisode(this.episodes, this.vid, true);
    if (next) {
      this.hasNext = true;
      this.nextLabel = next.vidIndex > 0 ? `下一集 · 第 ${next.vidIndex} 集` : '下一集';
    } else {
      this.hasNext = false;
      this.nextLabel = '下一集';
    }
    const previous = pickPreviousEpisode(this.episodes, this.vid);
    if (previous) {
      this.hasPrevious = true;
      this.previousLabel = previous.vidIndex > 0 ? `上一集 · 第 ${previous.vidIndex} 集` : '上一集';
    } else {
      this.hasPrevious = false;
      this.previousLabel = '上一集';
    }
  }

  private progressText(): string {
    const current = formatDuration(this.positionSec);
    const total = formatDuration(this.durationSec);
    if (total.length === 0) {
      return current.length > 0 ? current : '--:--';
    }
    return `${current.length > 0 ? current : '0:00'} / ${total}`;
  }

  // MARK: - 界面

  build() {
    Column() {
      // 顶部栏
      Row({ space: SPACE_S }) {
        Button('‹ 返回')
          .height(40)
          .fontSize(15)
          .fontColor(COLOR_TEXT_PRIMARY)
          .backgroundColor(Color.Transparent)
          .onClick(() => {
            router.back();
          })
        Text(this.currentTitle.length > 0 ? this.currentTitle : '播放')
          .fontSize(16)
          .fontWeight(FontWeight.Medium)
          .fontColor(COLOR_TEXT_PRIMARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      }
      .width('100%')
      .height(56)
      .padding({ left: SPACE_S, right: SPACE_L })
      .backgroundColor(COLOR_CANVAS)

      // 播放舞台
      Stack({ alignContent: Alignment.Center }) {
        if (this.videoSrc.length > 0 && !this.unsupported) {
          Video({
            src: this.videoSrc,
            controller: this.controller
          })
            .width('100%')
            .height('100%')
            .controls(true)
            .autoPlay(false)
            .loop(false)
            .objectFit(ImageFit.Contain)
            .onPrepared((event) => {
              this.handlePrepared(event ? event.duration : 0);
            })
            .onStart(() => {
              this.handleStart();
            })
            .onPause(() => {
              this.handlePause();
            })
            .onUpdate((event) => {
              this.handleUpdate(event ? event.time : 0);
            })
            .onFinish(() => {
              this.handleFinish();
            })
            .onError(() => {
              this.handleError();
            })
        }

        if (this.phase === LoadPhase.IDLE || this.phase === LoadPhase.LOADING) {
          Column({ space: SPACE_S }) {
            LoadingProgress()
              .width(40)
              .height(40)
              .color(COLOR_SURFACE)
            Text('正在准备播放…')
              .fontSize(14)
              .fontColor(COLOR_SURFACE)
          }
        } else if (this.phase === LoadPhase.ERROR) {
          Column({ space: SPACE_M }) {
            Text(this.unsupported ? '不支持的播放格式' : '无法播放')
              .fontSize(17)
              .fontWeight(FontWeight.Medium)
              .fontColor(COLOR_SURFACE)
            Text(this.errorMessage)
              .fontSize(14)
              .fontColor(COLOR_SURFACE)
              .textAlign(TextAlign.Center)
              .padding({ left: SPACE_L, right: SPACE_L })
            if (this.canRetry) {
              Button('重试')
                .height(40)
                .fontSize(14)
                .fontColor(COLOR_SURFACE)
                .backgroundColor(COLOR_BRAND_RED)
                .onClick(() => {
                  this.retry();
                })
            }
          }
          .padding(SPACE_XL)
        }
      }
      .width('100%')
      .layoutWeight(1)
      .backgroundColor(COLOR_STAGE)

      // 进度与信息
      Column({ space: SPACE_S }) {
        Row() {
          Text(this.progressText())
            .fontSize(13)
            .fontColor(COLOR_TEXT_SECONDARY)
          Blank()
          if (this.finished) {
            Text('已播放完毕')
              .fontSize(13)
              .fontColor(COLOR_SUCCESS)
          } else if (this.isPlaying) {
            Text('播放中')
              .fontSize(13)
              .fontColor(COLOR_TEXT_SECONDARY)
          }
        }
        .width('100%')

        if (this.phase === LoadPhase.READY || this.finished) {
          Row({ space: SPACE_S }) {
            Button(this.finished ? '重播' : (this.isPlaying ? '暂停' : '播放'))
              .height(44)
              .layoutWeight(1)
              .fontSize(15)
              .fontColor(COLOR_SURFACE)
              .backgroundColor(COLOR_BRAND_RED)
              .onClick(() => {
                this.togglePlayPause();
              })
            Button('从头播放')
              .height(44)
              .fontSize(14)
              .fontColor(COLOR_TEXT_PRIMARY)
              .backgroundColor(COLOR_SIDEBAR)
              .onClick(() => {
                this.replayFromStart();
              })
          }
          .width('100%')

          Row({ space: SPACE_S }) {
            Button(this.previousLabel)
              .height(44)
              .layoutWeight(1)
              .fontSize(14)
              .fontColor(this.hasPrevious ? COLOR_TEXT_PRIMARY : COLOR_TEXT_MUTED)
              .backgroundColor(COLOR_SURFACE)
              .border({ width: 1, color: COLOR_BORDER })
              .enabled(this.hasPrevious)
              .onClick(() => {
                this.playPrevious();
              })
            Button(this.nextLabel)
              .height(44)
              .layoutWeight(1)
              .fontSize(14)
              .fontColor(this.hasNext ? COLOR_TEXT_PRIMARY : COLOR_TEXT_MUTED)
              .backgroundColor(COLOR_SURFACE)
              .border({ width: 1, color: COLOR_BORDER })
              .enabled(this.hasNext)
              .onClick(() => {
                this.playNext();
              })
          }
          .width('100%')
        }

        Text('提示：本页为源码脚手架，未在真机/模拟器验证播放、后台与编码兼容；不支持（如 ByteVC2 等未验证编码）的线路会明确提示。播放地址仅用于内存播放，不写入本地资料。')
          .fontSize(12)
          .fontColor(COLOR_TEXT_MUTED)
      }
      .width('100%')
      .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_M, bottom: SPACE_L })
      .backgroundColor(COLOR_CANVAS)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(COLOR_CANVAS)
  }
}
