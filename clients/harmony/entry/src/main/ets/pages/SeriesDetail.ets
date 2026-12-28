// HongGuo HarmonyOS NEXT — 剧集详情页（分集列表 + 已看/进度 + 收藏/追剧）
// 数据：GET /api/series/:id（Result 包装）；本机资料来自 LibraryStore（preferences）。
// 状态：源码脚手架，未编译、未在 DevEco Studio / 真机 / 模拟器运行。

import { router } from '@kit.ArkUI';
import {
  Episode,
  PlaybackProgress,
  PlayerParams,
  Series,
  SeriesDetailParams
} from '../model/Models';
import { contentRepository, SeriesDetailData } from '../services/ContentRepository';
import { LibraryStore } from '../store/LibraryStore';
import { formatDuration, orderByVidIndex, resumePosition } from '../model/PlaybackRules';
import {
  COLOR_BORDER,
  COLOR_BRAND_RED,
  COLOR_BRAND_RED_SELECTION,
  COLOR_CANVAS,
  COLOR_SIDEBAR,
  COLOR_SUCCESS,
  COLOR_SURFACE,
  COLOR_TEXT_MUTED,
  COLOR_TEXT_PRIMARY,
  COLOR_TEXT_SECONDARY,
  LoadPhase,
  RADIUS_CONTROL,
  RADIUS_POSTER,
  SPACE_L,
  SPACE_M,
  SPACE_S,
  SPACE_XL
} from '../common/Theme';

@Entry
@Component
struct SeriesDetail {
  @State phase: LoadPhase = LoadPhase.IDLE;
  @State series: Series = new Series();
  @State episodes: Episode[] = [];
  @State progressList: PlaybackProgress[] = [];
  @State errorMessage: string = '';
  @State favorite: boolean = false;
  @State followed: boolean = false;
  @State resumeVid: string = '';
  @State resumeText: string = '';

  private seriesId: string = '';
  private libraryStore: LibraryStore = LibraryStore.getInstance();

  aboutToAppear(): void {
    const rawParams = router.getParams();
    const params = rawParams as SeriesDetailParams | undefined;
    if (params && typeof params.seriesId === 'string' && params.seriesId.length > 0) {
      this.seriesId = params.seriesId;
      this.load();
    } else {
      this.errorMessage = '缺少剧集参数，无法加载详情';
      this.phase = LoadPhase.ERROR;
    }
  }

  onPageShow(): void {
    // 从播放页返回后刷新进度/已看状态（播放页写入 LibraryStore）。
    this.refreshLibraryState();
  }

  private async load(): Promise<void> {
    this.phase = LoadPhase.LOADING;
    const result = await contentRepository.series(this.seriesId);
    if (result.ok && result.data !== undefined) {
      const data: SeriesDetailData = result.data;
      this.series = data.series;
      this.episodes = orderByVidIndex(data.episodes);
      this.libraryStore.rememberSeries(this.series);
      this.refreshLibraryState();
      this.phase = LoadPhase.READY;
    } else {
      this.errorMessage = result.error ? result.error.message : '加载失败，请稍后重试';
      this.phase = LoadPhase.ERROR;
    }
  }

  private refreshLibraryState(): void {
    if (this.seriesId.length === 0) {
      return;
    }
    this.favorite = this.libraryStore.isFavorite(this.seriesId);
    this.followed = this.libraryStore.isFollowed(this.seriesId);
    this.progressList = this.libraryStore.getProgressList(this.seriesId);
    this.computeResume();
  }

  /** 续播目标：未完成且有进度的最近一条进度对应的分集。 */
  private computeResume(): void {
    let best: PlaybackProgress | undefined = undefined;
    for (let i = 0; i < this.progressList.length; i++) {
      const p = this.progressList[i];
      if (!p.completed && p.positionSec > 0) {
        if (!best || p.updatedAt > best.updatedAt) {
          best = p;
        }
      }
    }
    if (!best) {
      this.resumeVid = '';
      this.resumeText = '';
      return;
    }
    let episode: Episode | undefined = undefined;
    for (let i = 0; i < this.episodes.length; i++) {
      if (this.episodes[i].vid === best.vid) {
        episode = this.episodes[i];
        break;
      }
    }
    if (!episode) {
      this.resumeVid = '';
      this.resumeText = '';
      return;
    }
    const durationHint = episode.durationSec > 0 ? episode.durationSec : undefined;
    const position = resumePosition(best, durationHint);
    this.resumeVid = episode.vid;
    if (position > 0) {
      this.resumeText = `继续播放 第 ${episode.vidIndex} 集 · ${formatDuration(position)}`;
    } else {
      this.resumeText = `播放 第 ${episode.vidIndex} 集`;
    }
  }

  private progressFor(vid: string): PlaybackProgress | undefined {
    for (let i = 0; i < this.progressList.length; i++) {
      if (this.progressList[i].vid === vid) {
        return this.progressList[i];
      }
    }
    return undefined;
  }

  private isCompleted(vid: string): boolean {
    const progress = this.progressFor(vid);
    return progress !== undefined && progress.completed;
  }

  private episodeStatusText(vid: string): string {
    const progress = this.progressFor(vid);
    if (!progress) {
      return '未看';
    }
    if (progress.completed) {
      return '已看';
    }
    if (progress.positionSec > 0) {
      if (progress.durationSec > 0) {
        const ratio = Math.max(0, Math.min(1, progress.positionSec / progress.durationSec));
        return `看到 ${Math.round(ratio * 100)}%`;
      }
      return `看到 ${Math.floor(progress.positionSec)} 秒`;
    }
    return '未看';
  }

  private statusColor(vid: string): string {
    const progress = this.progressFor(vid);
    if (progress && progress.completed) {
      return COLOR_SUCCESS;
    }
    if (progress && progress.positionSec > 0) {
      return COLOR_BRAND_RED;
    }
    return COLOR_TEXT_MUTED;
  }

  private toggleFavorite(): void {
    if (this.phase !== LoadPhase.READY) {
      return;
    }
    this.libraryStore.toggleFavorite(this.series);
    this.refreshLibraryState();
  }

  private toggleFollowed(): void {
    if (this.phase !== LoadPhase.READY) {
      return;
    }
    this.libraryStore.toggleFollowed(this.series);
    this.refreshLibraryState();
  }

  private openEpisode(vid: string): void {
    if (vid.length === 0) {
      return;
    }
    const params = new PlayerParams();
    params.seriesId = this.seriesId;
    params.vid = vid;
    router.pushUrl({ url: 'pages/Player', params: params });
  }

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
        Text(this.series.title.length > 0 ? this.series.title : '剧集详情')
          .fontSize(18)
          .fontWeight(FontWeight.Medium)
          .fontColor(COLOR_TEXT_PRIMARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      }
      .width('100%')
      .height(56)
      .padding({ left: SPACE_S, right: SPACE_L })

      if (this.phase === LoadPhase.IDLE || this.phase === LoadPhase.LOADING) {
        Column({ space: SPACE_S }) {
          Text('正在加载剧集…')
            .fontSize(16)
            .fontColor(COLOR_TEXT_PRIMARY)
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else if (this.phase === LoadPhase.ERROR) {
        Column({ space: SPACE_M }) {
          Text('剧集加载失败')
            .fontSize(17)
            .fontWeight(FontWeight.Medium)
            .fontColor(COLOR_TEXT_PRIMARY)
          Text(this.errorMessage)
            .fontSize(14)
            .fontColor(COLOR_TEXT_SECONDARY)
            .textAlign(TextAlign.Center)
            .padding({ left: SPACE_XL, right: SPACE_XL })
          Button('重试')
            .height(44)
            .fontColor(COLOR_SURFACE)
            .backgroundColor(COLOR_BRAND_RED)
            .onClick(() => {
              this.load();
            })
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else {
        List({ space: 0 }) {
          // 头部
          ListItem() {
            Row({ space: SPACE_M }) {
              Image(this.series.coverUrl)
                .width(104)
                .height(139)
                .objectFit(ImageFit.Cover)
                .borderRadius(RADIUS_POSTER)
                .backgroundColor(COLOR_SIDEBAR)
                .alt($r('app.media.startIcon'))
              Column({ space: 6 }) {
                Text(this.series.title.length > 0 ? this.series.title : '未命名剧集')
                  .fontSize(20)
                  .fontWeight(FontWeight.Bold)
                  .fontColor(COLOR_TEXT_PRIMARY)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                if (this.series.totalEpisodes > 0) {
                  Text(`共 ${this.series.totalEpisodes} 集`)
                    .fontSize(13)
                    .fontColor(COLOR_TEXT_SECONDARY)
                }
                if (this.series.summary.length > 0) {
                  Text(this.series.summary)
                    .fontSize(13)
                    .fontColor(COLOR_TEXT_SECONDARY)
                    .maxLines(4)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start)
            }
            .width('100%')
            .alignItems(VerticalAlign.Top)
            .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_M, bottom: SPACE_M })
          }

          // 操作区
          ListItem() {
            Column({ space: SPACE_S }) {
              Row({ space: SPACE_M }) {
                Button(this.favorite ? '已收藏' : '收藏')
                  .height(44)
                  .fontSize(15)
                  .fontColor(this.favorite ? COLOR_SURFACE : COLOR_TEXT_PRIMARY)
                  .backgroundColor(this.favorite ? COLOR_BRAND_RED : COLOR_SIDEBAR)
                  .onClick(() => {
                    this.toggleFavorite();
                  })
                Button(this.followed ? '已追剧' : '追剧')
                  .height(44)
                  .fontSize(15)
                  .fontColor(this.followed ? COLOR_SURFACE : COLOR_TEXT_PRIMARY)
                  .backgroundColor(this.followed ? COLOR_BRAND_RED : COLOR_SIDEBAR)
                  .onClick(() => {
                    this.toggleFollowed();
                  })
              }
              .width('100%')

              if (this.resumeVid.length > 0) {
                Button(this.resumeText)
                  .width('100%')
                  .height(48)
                  .fontSize(15)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(COLOR_SURFACE)
                  .backgroundColor(COLOR_BRAND_RED)
                  .onClick(() => {
                    this.openEpisode(this.resumeVid);
                  })
              }
            }
            .width('100%')
            .padding({ left: SPACE_L, right: SPACE_L, bottom: SPACE_M })
          }

          // 选集标题
          ListItem() {
            Text(`选集（${this.episodes.length}）`)
              .fontSize(18)
              .fontWeight(FontWeight.Medium)
              .fontColor(COLOR_TEXT_PRIMARY)
              .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_L, bottom: SPACE_S })
          }

          if (this.episodes.length === 0) {
            ListItem() {
              Text('暂无可播放的分集（服务端没有返回分集列表）。')
                .fontSize(14)
                .fontColor(COLOR_TEXT_SECONDARY)
                .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_L, bottom: SPACE_XL })
            }
          } else {
            ForEach(this.episodes, (episode: Episode) => {
              ListItem() {
                Row({ space: SPACE_M }) {
                  Text(`${episode.vidIndex}`)
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.statusColor(episode.vid))
                    .width(40)
                    .height(40)
                    .textAlign(TextAlign.Center)
                    .backgroundColor(this.isCompleted(episode.vid) ? COLOR_BRAND_RED_SELECTION : COLOR_SIDEBAR)
                    .borderRadius(8)
                  Column({ space: 2 }) {
                    Text(episode.title.length > 0 ? episode.title : `第 ${episode.vidIndex} 集`)
                      .fontSize(15)
                      .fontColor(COLOR_TEXT_PRIMARY)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                    Row({ space: SPACE_S }) {
                      Text(this.episodeStatusText(episode.vid))
                        .fontSize(12)
                        .fontColor(this.statusColor(episode.vid))
                      if (episode.durationSec > 0) {
                        Text(formatDuration(episode.durationSec))
                          .fontSize(12)
                          .fontColor(COLOR_TEXT_MUTED)
                      }
                    }
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start)
                  Text('播放')
                    .fontSize(13)
                    .fontColor(COLOR_BRAND_RED)
                    .padding({ left: SPACE_S, right: SPACE_S, top: 6, bottom: 6 })
                    .backgroundColor(COLOR_BRAND_RED_SELECTION)
                    .borderRadius(RADIUS_CONTROL)
                }
                .width('100%')
                .constraintSize({ minHeight: 56 })
                .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_S, bottom: SPACE_S })
                .onClick(() => {
                  this.openEpisode(episode.vid);
                })
              }
            }, (episode: Episode) => `${episode.seriesId}:${episode.vid}`)
          }
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Off)
        .divider({ strokeWidth: 1, color: COLOR_BORDER, startMargin: SPACE_L, endMargin: SPACE_L })
        .backgroundColor(COLOR_CANVAS)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(COLOR_CANVAS)
  }
}
