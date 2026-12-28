// HongGuo HarmonyOS NEXT — 首页（Tabs：首页 / 搜索 / 资料库 / 设置）
// 触屏优先：底部 Tabs、最小 44vp 点击区域、加载/空/失败状态齐全。
// 数据：/api 经 ContentRepository（Result 包装、错误脱敏）；本机资料经 LibraryStore（preferences）。
// 状态：源码脚手架，未编译、未在 DevEco Studio / 真机 / 模拟器运行；未连接真实服务端验证。

import { common } from '@kit.AbilityKit';
import { promptAction, router } from '@kit.ArkUI';
import {
  LibraryItem,
  PlaybackProgress,
  PlayerParams,
  Series,
  SeriesDetailParams
} from '../model/Models';
import {
  contentRepository,
  HomeSectionData
} from '../services/ContentRepository';
import { LibraryStore } from '../store/LibraryStore';
import {
  COLOR_BRAND_RED,
  COLOR_BRAND_RED_SELECTION,
  COLOR_BORDER,
  COLOR_CANVAS,
  COLOR_DANGER,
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
struct Index {
  // 标签页
  @State currentTab: number = 0;

  // 首页
  @State homePhase: LoadPhase = LoadPhase.IDLE;
  @State homeSections: HomeSectionData[] = [];
  @State homeError: string = '';

  // 搜索
  @State query: string = '';
  @State submittedQuery: string = '';
  @State searchPhase: LoadPhase = LoadPhase.IDLE;
  @State searchItems: Series[] = [];
  @State searchError: string = '';
  @State searchPage: number = 1;
  @State searchHasMore: boolean = false;
  @State searchLoadingMore: boolean = false;

  // 资料库
  @State libraryFilter: string = 'favorite';
  @State libraryItems: LibraryItem[] = [];
  @State recentProgress: PlaybackProgress[] = [];
  @State libraryReady: boolean = false;

  // 设置
  @State serverUrl: string = contentRepository.getBaseUrl();
  @State serverMessage: string = '';
  @State autoNext: boolean = true;
  @State themePreference: string = 'system';

  private themeOptions: string[] = ['system', 'light', 'dark'];
  private filterOptions: string[] = ['favorite', 'followed', 'managed'];
  private libraryStore: LibraryStore = LibraryStore.getInstance();

  aboutToAppear(): void {
    this.bootstrap();
  }

  onPageShow(): void {
    this.refreshLibrary();
  }

  // MARK: - 初始化

  private async bootstrap(): Promise<void> {
    try {
      const context = getContext(this) as common.UIAbilityContext;
      await this.libraryStore.init(context);
    } catch (err) {
      // LibraryStore.init 内部已处理失败并回退；此处仅兜底，保证页面可继续使用。
    }
    this.libraryReady = true;
    const settings = this.libraryStore.getSettings();
    this.autoNext = settings.playback.autoNext;
    this.themePreference = settings.theme;
    this.refreshLibrary();
    this.loadHome();
  }

  private async loadHome(): Promise<void> {
    this.homePhase = LoadPhase.LOADING;
    const result = await contentRepository.home();
    if (result.ok && result.data !== undefined) {
      this.homeSections = result.data.sections;
      this.homePhase = LoadPhase.READY;
    } else {
      this.homeError = result.error ? result.error.message : '加载失败，请稍后重试';
      this.homePhase = LoadPhase.ERROR;
    }
  }

  private refreshLibrary(): void {
    if (this.libraryFilter === 'followed') {
      this.libraryItems = this.libraryStore.getFollowedItems();
    } else if (this.libraryFilter === 'managed') {
      this.libraryItems = this.libraryStore.getManagedItems();
    } else {
      this.libraryItems = this.libraryStore.getFavoriteItems();
    }
    this.recentProgress = this.libraryStore.getRecentProgress(12);
  }

  // MARK: - 搜索

  private submitSearch(): void {
    const trimmed = this.query.trim();
    if (trimmed.length === 0) {
      this.searchPhase = LoadPhase.IDLE;
      this.searchItems = [];
      return;
    }
    this.submittedQuery = trimmed;
    this.searchPage = 1;
    this.searchHasMore = false;
    this.runSearch(trimmed, 1);
  }

  private async runSearch(keyword: string, page: number): Promise<void> {
    if (page <= 1) {
      this.searchPhase = LoadPhase.LOADING;
      this.searchItems = [];
    } else {
      this.searchLoadingMore = true;
    }
    const result = await contentRepository.search(keyword, page);
    if (page <= 1) {
      if (result.ok && result.data !== undefined) {
        this.searchItems = result.data.items;
        this.searchPage = Math.max(1, result.data.page);
        this.searchHasMore = result.data.hasMore;
        this.searchPhase = LoadPhase.READY;
      } else {
        this.searchError = result.error ? result.error.message : '搜索失败，请稍后重试';
        this.searchPhase = LoadPhase.ERROR;
      }
    } else {
      // 加载更多：失败时保留已有结果，不打断浏览。
      if (result.ok && result.data !== undefined && this.submittedQuery === keyword) {
        const merged: Series[] = this.searchItems.slice();
        result.data.items.forEach((item: Series) => {
          let exists = false;
          for (let i = 0; i < merged.length; i++) {
            if (merged[i].seriesId === item.seriesId) {
              exists = true;
              break;
            }
          }
          if (!exists) {
            merged.push(item);
          }
        });
        this.searchItems = merged;
        this.searchPage = this.searchPage + 1;
        this.searchHasMore = result.data.hasMore;
      }
    }
    this.searchLoadingMore = false;
  }

  // MARK: - 导航

  private openSeries(series: Series): void {
    if (series.seriesId.length === 0) {
      return;
    }
    const params = new SeriesDetailParams();
    params.seriesId = series.seriesId;
    router.pushUrl({ url: 'pages/SeriesDetail', params: params });
  }

  private openPlayer(progress: PlaybackProgress): void {
    const params = new PlayerParams();
    params.seriesId = progress.seriesId;
    params.vid = progress.vid;
    router.pushUrl({ url: 'pages/Player', params: params });
  }

  private seriesFromItem(item: LibraryItem): Series {
    const series = new Series();
    series.seriesId = item.seriesId;
    series.title = item.title;
    series.coverUrl = item.coverUrl;
    series.updatedAt = item.updatedAt;
    return series;
  }

  // MARK: - 设置行为

  private saveServerUrl(): void {
    if (contentRepository.setBaseUrl(this.serverUrl)) {
      this.serverUrl = contentRepository.getBaseUrl();
      this.serverMessage = '已保存，新的请求将使用该地址';
      promptAction.showToast({ message: '服务器地址已保存' });
    } else {
      this.serverMessage = '地址无效：只支持 http:// 或 https:// 开头';
      promptAction.showToast({ message: '服务器地址无效' });
    }
  }

  private restoreServerUrl(): void {
    contentRepository.setBaseUrl('http://127.0.0.1:8787');
    this.serverUrl = contentRepository.getBaseUrl();
    this.serverMessage = '已恢复默认本地地址';
  }

  private selectTheme(theme: string): void {
    this.themePreference = theme;
    this.libraryStore.setTheme(theme);
  }

  private themeTitle(theme: string): string {
    if (theme === 'light') { return '浅色'; }
    if (theme === 'dark') { return '深色'; }
    return '跟随系统';
  }

  private filterTitle(key: string): string {
    if (key === 'followed') { return '追剧'; }
    if (key === 'managed') { return '管理'; }
    return '收藏';
  }

  private filterEmptyTitle(): string {
    if (this.libraryFilter === 'followed') { return '还没有追剧'; }
    if (this.libraryFilter === 'managed') { return '还没有加入管理的剧集'; }
    return '还没有收藏的剧集';
  }

  private filterEmptyMessage(): string {
    if (this.libraryFilter === 'followed') { return '在剧集详情页点击“追剧”，之后可在这里集中查看。'; }
    if (this.libraryFilter === 'managed') { return '在剧集详情页点击“管理”，把正在看的剧加入资料库管理。'; }
    return '在剧集详情页点击“收藏”，之后可在这里快速找到。';
  }

  // MARK: - 根布局

  build() {
    Tabs({ barPosition: BarPosition.End, index: this.currentTab }) {
      TabContent() {
        this.HomeTab()
      }
      .tabBar(this.TabLabel(0, '首页'))

      TabContent() {
        this.SearchTab()
      }
      .tabBar(this.TabLabel(1, '搜索'))

      TabContent() {
        this.LibraryTab()
      }
      .tabBar(this.TabLabel(2, '资料库'))

      TabContent() {
        this.SettingsTab()
      }
      .tabBar(this.TabLabel(3, '设置'))
    }
    .barHeight(60)
    .barBackgroundColor(COLOR_SURFACE)
    .backgroundColor(COLOR_CANVAS)
    .onChange((index: number) => {
      this.currentTab = index;
      if (index === 2) {
        this.refreshLibrary();
      }
    })
  }

  @Builder
  TabLabel(index: number, title: string) {
    Column() {
      Text(title)
        .fontSize(this.currentTab === index ? 15 : 14)
        .fontWeight(this.currentTab === index ? FontWeight.Bold : FontWeight.Normal)
        .fontColor(this.currentTab === index ? COLOR_BRAND_RED : COLOR_TEXT_SECONDARY)
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
  }

  // MARK: - 通用状态块

  @Builder
  StateBlock(title: string, message: string) {
    Column({ space: SPACE_S }) {
      Text(title)
        .fontSize(17)
        .fontWeight(FontWeight.Medium)
        .fontColor(COLOR_TEXT_PRIMARY)
      if (message.length > 0) {
        Text(message)
          .fontSize(14)
          .fontColor(COLOR_TEXT_SECONDARY)
          .textAlign(TextAlign.Center)
          .padding({ left: SPACE_XL, right: SPACE_XL })
      }
    }
    .width('100%')
    .padding({ top: 56, bottom: 20 })
    .justifyContent(FlexAlign.Center)
  }

  // MARK: - 首页 Tab

  @Builder
  HomeTab() {
    Column() {
      Row() {
        Text('首页')
          .fontSize(24)
          .fontWeight(FontWeight.Bold)
          .fontColor(COLOR_TEXT_PRIMARY)
        Blank()
        Button('刷新')
          .fontSize(14)
          .height(36)
          .fontColor(COLOR_BRAND_RED)
          .backgroundColor(COLOR_BRAND_RED_SELECTION)
          .onClick(() => {
            this.loadHome();
          })
      }
      .width('100%')
      .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_M, bottom: SPACE_S })

      if (this.homePhase === LoadPhase.IDLE || this.homePhase === LoadPhase.LOADING) {
        this.StateBlock('正在加载首页…', '')
      } else if (this.homePhase === LoadPhase.ERROR) {
        this.StateBlock('首页加载失败', this.homeError)
        Button('重试')
          .height(44)
          .fontColor(COLOR_SURFACE)
          .backgroundColor(COLOR_BRAND_RED)
          .onClick(() => {
            this.loadHome();
          })
      } else if (this.homeSections.length === 0) {
        this.StateBlock('暂无内容', '服务端尚未返回任何片单；本应用不伪造或内置任何剧集内容。')
        Button('重新加载')
          .height(44)
          .fontColor(COLOR_SURFACE)
          .backgroundColor(COLOR_BRAND_RED)
          .onClick(() => {
            this.loadHome();
          })
      } else {
        List({ space: 20 }) {
          ForEach(this.homeSections, (section: HomeSectionData) => {
            ListItem() {
              this.Shelf(section)
            }
          }, (section: HomeSectionData) => section.id + '|' + section.title)
        }
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Off)
        .padding({ top: SPACE_S, bottom: SPACE_XL })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(COLOR_CANVAS)
  }

  @Builder
  Shelf(section: HomeSectionData) {
    Column({ space: SPACE_M }) {
      Text(section.title.length > 0 ? section.title : '推荐')
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor(COLOR_TEXT_PRIMARY)
        .padding({ left: SPACE_L, right: SPACE_L })

      if (section.items.length === 0) {
        Text('该片单暂时为空')
          .fontSize(14)
          .fontColor(COLOR_TEXT_SECONDARY)
          .padding({ left: SPACE_L, right: SPACE_L })
      } else {
        Scroll() {
          Row({ space: SPACE_M }) {
            ForEach(section.items, (series: Series) => {
              this.PosterCard(series)
            }, (series: Series) => series.seriesId)
          }
          .padding({ left: SPACE_L, right: SPACE_L })
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%')
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  PosterCard(series: Series) {
    Column({ space: SPACE_S }) {
      Image(series.coverUrl)
        .width(120)
        .height(160)
        .objectFit(ImageFit.Cover)
        .borderRadius(RADIUS_POSTER)
        .backgroundColor(COLOR_SIDEBAR)
        .alt($r('app.media.startIcon'))
      Text(series.title.length > 0 ? series.title : '未命名剧集')
        .fontSize(13)
        .fontColor(COLOR_TEXT_PRIMARY)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width(120)
        .textAlign(TextAlign.Start)
    }
    .width(120)
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      this.openSeries(series);
    })
  }

  // MARK: - 搜索 Tab

  @Builder
  SearchTab() {
    Column() {
      Row({ space: SPACE_S }) {
        TextInput({ placeholder: '搜索剧名或关键词', text: this.query })
          .layoutWeight(1)
          .height(44)
          .fontSize(15)
          .backgroundColor(COLOR_SURFACE)
          .borderRadius(RADIUS_CONTROL)
          .border({ width: 1, color: COLOR_BORDER })
          .onChange((value: string) => {
            this.query = value;
          })
          .onSubmit(() => {
            this.submitSearch();
          })
        Button('搜索')
          .height(44)
          .fontSize(15)
          .fontColor(COLOR_SURFACE)
          .backgroundColor(COLOR_BRAND_RED)
          .enabled(this.query.trim().length > 0)
          .onClick(() => {
            this.submitSearch();
          })
      }
      .width('100%')
      .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_M, bottom: SPACE_M })

      if (this.searchPhase === LoadPhase.IDLE) {
        this.StateBlock('搜索剧集', '输入剧名或关键词后点击“搜索”。结果以服务端 /api 实际返回为准。')
      } else if (this.searchPhase === LoadPhase.LOADING) {
        this.StateBlock('正在搜索…', '')
      } else if (this.searchPhase === LoadPhase.ERROR) {
        this.StateBlock('搜索失败', this.searchError)
        Button('重试')
          .height(44)
          .fontColor(COLOR_SURFACE)
          .backgroundColor(COLOR_BRAND_RED)
          .onClick(() => {
            this.runSearch(this.submittedQuery, 1);
          })
      } else if (this.searchItems.length === 0) {
        this.StateBlock('没有找到相关剧集', '没有与“' + this.submittedQuery + '”匹配的结果，试试更短的关键词。')
      } else {
        List({ space: 0 }) {
          ForEach(this.searchItems, (series: Series) => {
            ListItem() {
              this.SearchRow(series)
            }
          }, (series: Series) => series.seriesId)
          if (this.searchHasMore) {
            ListItem() {
              Button(this.searchLoadingMore ? '加载中…' : '加载更多')
                .height(44)
                .width('90%')
                .margin({ top: SPACE_M, bottom: SPACE_XL })
                .fontColor(COLOR_BRAND_RED)
                .backgroundColor(COLOR_BRAND_RED_SELECTION)
                .enabled(!this.searchLoadingMore)
                .onClick(() => {
                  this.runSearch(this.submittedQuery, this.searchPage + 1);
                })
            }
          }
        }
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Off)
        .divider({ strokeWidth: 1, color: COLOR_BORDER, startMargin: SPACE_L, endMargin: SPACE_L })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(COLOR_CANVAS)
  }

  @Builder
  SearchRow(series: Series) {
    Row({ space: SPACE_M }) {
      Image(series.coverUrl)
        .width(60)
        .height(80)
        .objectFit(ImageFit.Cover)
        .borderRadius(8)
        .backgroundColor(COLOR_SIDEBAR)
        .alt($r('app.media.startIcon'))
      Column({ space: 4 }) {
        Text(series.title.length > 0 ? series.title : '未命名剧集')
          .fontSize(16)
          .fontWeight(FontWeight.Medium)
          .fontColor(COLOR_TEXT_PRIMARY)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (series.totalEpisodes > 0) {
          Text('共 ' + series.totalEpisodes + ' 集')
            .fontSize(12)
            .fontColor(COLOR_TEXT_SECONDARY)
        }
        if (series.summary.length > 0) {
          Text(series.summary)
            .fontSize(12)
            .fontColor(COLOR_TEXT_SECONDARY)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      Text('›')
        .fontSize(22)
        .fontColor(COLOR_TEXT_MUTED)
    }
    .width('100%')
    .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_M, bottom: SPACE_M })
    .onClick(() => {
      this.openSeries(series);
    })
  }

  // MARK: - 资料库 Tab

  @Builder
  LibraryTab() {
    Column() {
      Row() {
        Text('资料库')
          .fontSize(24)
          .fontWeight(FontWeight.Bold)
          .fontColor(COLOR_TEXT_PRIMARY)
        Blank()
        Text(this.libraryStore.isPersistenceAvailable() ? '本机存储可用' : '仅内存运行')
          .fontSize(12)
          .fontColor(this.libraryStore.isPersistenceAvailable() ? COLOR_SUCCESS : COLOR_DANGER)
      }
      .width('100%')
      .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_M, bottom: SPACE_S })

      Row({ space: SPACE_S }) {
        ForEach(this.filterOptions, (key: string) => {
          Text(this.filterTitle(key))
            .fontSize(14)
            .fontWeight(this.libraryFilter === key ? FontWeight.Bold : FontWeight.Normal)
            .fontColor(this.libraryFilter === key ? COLOR_SURFACE : COLOR_TEXT_SECONDARY)
            .backgroundColor(this.libraryFilter === key ? COLOR_BRAND_RED : COLOR_SURFACE)
            .borderRadius(RADIUS_CONTROL)
            .height(36)
            .padding({ left: SPACE_L, right: SPACE_L })
            .textAlign(TextAlign.Center)
            .onClick(() => {
              this.libraryFilter = key;
              this.refreshLibrary();
            })
        }, (key: string) => key)
        Blank()
      }
      .width('100%')
      .padding({ left: SPACE_L, right: SPACE_L, bottom: SPACE_S })

      if (!this.libraryReady) {
        this.StateBlock('正在读取本机资料…', '')
      } else if (this.libraryItems.length === 0 && this.recentProgress.length === 0) {
        this.StateBlock(this.filterEmptyTitle(), this.filterEmptyMessage())
      } else {
        List({ space: 0 }) {
          ForEach(this.libraryItems, (item: LibraryItem) => {
            ListItem() {
              this.LibraryRow(item)
            }
          }, (item: LibraryItem) => item.seriesId)

          if (this.recentProgress.length > 0) {
            ListItem() {
              Text('最近观看')
                .fontSize(17)
                .fontWeight(FontWeight.Medium)
                .fontColor(COLOR_TEXT_PRIMARY)
                .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_XL, bottom: SPACE_S })
            }
            ForEach(this.recentProgress, (progress: PlaybackProgress) => {
              ListItem() {
                this.RecentRow(progress)
              }
            }, (progress: PlaybackProgress) => progress.seriesId + ':' + progress.vid + ':' + progress.updatedAt)
          }
        }
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Off)
        .divider({ strokeWidth: 1, color: COLOR_BORDER, startMargin: SPACE_L, endMargin: SPACE_L })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(COLOR_CANVAS)
  }

  @Builder
  LibraryRow(item: LibraryItem) {
    Row({ space: SPACE_M }) {
      Image(item.coverUrl)
        .width(56)
        .height(75)
        .objectFit(ImageFit.Cover)
        .borderRadius(8)
        .backgroundColor(COLOR_SIDEBAR)
        .alt($r('app.media.startIcon'))
      Column({ space: 4 }) {
        Text(item.title.length > 0 ? item.title : '未命名剧集')
          .fontSize(16)
          .fontWeight(FontWeight.Medium)
          .fontColor(COLOR_TEXT_PRIMARY)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Row({ space: SPACE_S }) {
          if (item.favorite) {
            Text('收藏').fontSize(11).fontColor(COLOR_BRAND_RED)
          }
          if (item.followed) {
            Text('追剧').fontSize(11).fontColor(COLOR_SUCCESS)
          }
          if (item.managed) {
            Text('管理').fontSize(11).fontColor(COLOR_TEXT_SECONDARY)
          }
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      Text('›')
        .fontSize(22)
        .fontColor(COLOR_TEXT_MUTED)
    }
    .width('100%')
    .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_M, bottom: SPACE_M })
    .onClick(() => {
      this.openSeries(this.seriesFromItem(item));
    })
  }

  @Builder
  RecentRow(progress: PlaybackProgress) {
    Row({ space: SPACE_M }) {
      Text(progress.completed ? '已看完' : '继续')
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor(progress.completed ? COLOR_SUCCESS : COLOR_BRAND_RED)
        .width(48)
      Column({ space: 2 }) {
        Text('第 ' + progress.vidIndex + ' 集')
          .fontSize(15)
          .fontColor(COLOR_TEXT_PRIMARY)
        Text(this.progressStatusText(progress))
          .fontSize(12)
          .fontColor(COLOR_TEXT_SECONDARY)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      Text('›')
        .fontSize(22)
        .fontColor(COLOR_TEXT_MUTED)
    }
    .width('100%')
    .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_M, bottom: SPACE_M })
    .onClick(() => {
      this.openPlayer(progress);
    })
  }

  private progressStatusText(progress: PlaybackProgress): string {
    if (progress.completed) {
      return '已看完';
    }
    if (progress.durationSec > 0) {
      const ratio = Math.max(0, Math.min(1, progress.positionSec / progress.durationSec));
      return '已看 ' + Math.round(ratio * 100) + '%';
    }
    if (progress.positionSec > 0) {
      return '看到 ' + Math.floor(progress.positionSec) + ' 秒';
    }
    return '尚未开始';
  }

  // MARK: - 设置 Tab

  @Builder
  SettingsTab() {
    Scroll() {
      Column({ space: SPACE_M }) {
        // 服务器（设备本地设置，不进入同步）
        Column({ space: SPACE_S }) {
          Text('服务器')
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor(COLOR_TEXT_PRIMARY)
          TextInput({ placeholder: 'http://127.0.0.1:8787', text: this.serverUrl })
            .height(44)
            .fontSize(14)
            .backgroundColor(COLOR_CANVAS)
            .borderRadius(RADIUS_CONTROL)
            .border({ width: 1, color: COLOR_BORDER })
            .onChange((value: string) => {
              this.serverUrl = value;
            })
          Row({ space: SPACE_S }) {
            Button('保存地址')
              .height(40)
              .fontSize(14)
              .fontColor(COLOR_SURFACE)
              .backgroundColor(COLOR_BRAND_RED)
              .onClick(() => {
                this.saveServerUrl();
              })
            Button('恢复默认')
              .height(40)
              .fontSize(14)
              .fontColor(COLOR_TEXT_PRIMARY)
              .backgroundColor(COLOR_SIDEBAR)
              .onClick(() => {
                this.restoreServerUrl();
              })
          }
          if (this.serverMessage.length > 0) {
            Text(this.serverMessage)
              .fontSize(12)
              .fontColor(COLOR_TEXT_SECONDARY)
          }
          Text('服务器地址属于设备本地设置，不参与同步。生产环境请使用 HTTPS；在 DevEco 模拟器/真机上请填写可访问的服务端地址。')
            .fontSize(12)
            .fontColor(COLOR_TEXT_MUTED)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACE_L)
        .backgroundColor(COLOR_SURFACE)
        .borderRadius(RADIUS_POSTER)

        // 播放与外观（可同步白名单字段）
        Column({ space: SPACE_M }) {
          Text('播放与外观（可同步字段）')
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor(COLOR_TEXT_PRIMARY)
          Row() {
            Text('自动播放下一集')
              .fontSize(15)
              .fontColor(COLOR_TEXT_PRIMARY)
            Blank()
            Toggle({ type: ToggleType.Switch, isOn: this.autoNext })
              .selectedColor(COLOR_BRAND_RED)
              .onChange((isOn: boolean) => {
                this.autoNext = isOn;
                this.libraryStore.setAutoNext(isOn);
              })
          }
          .width('100%')
          .height(44)
          Row({ space: SPACE_S }) {
            Text('外观')
              .fontSize(15)
              .fontColor(COLOR_TEXT_PRIMARY)
            Blank()
            ForEach(this.themeOptions, (theme: string) => {
              Text(this.themeTitle(theme))
                .fontSize(13)
                .fontColor(this.themePreference === theme ? COLOR_SURFACE : COLOR_TEXT_SECONDARY)
                .backgroundColor(this.themePreference === theme ? COLOR_BRAND_RED : COLOR_CANVAS)
                .borderRadius(RADIUS_CONTROL)
                .height(36)
                .padding({ left: SPACE_M, right: SPACE_M })
                .textAlign(TextAlign.Center)
                .onClick(() => {
                  this.selectTheme(theme);
                })
            }, (theme: string) => theme)
          }
          .width('100%')
          .height(44)
          Text('以上字段属于可同步白名单；HongGuo Sync 尚未接入，当前只保存在本机。主题偏好保存后在下次启动生效（本次运行不强制切换外观）。')
            .fontSize(12)
            .fontColor(COLOR_TEXT_MUTED)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACE_L)
        .backgroundColor(COLOR_SURFACE)
        .borderRadius(RADIUS_POSTER)

        // 未接入能力（如实展示）
        Column({ space: SPACE_S }) {
          Text('尚未接入的能力')
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor(COLOR_TEXT_PRIMARY)
          this.InfoRow('离线下载', '未实现')
          this.InfoRow('下载清晰度偏好', this.libraryStore.getSettings().downloads.quality)
          this.InfoRow('通知与提醒', '未实现')
          this.InfoRow('官方账号登录', '未接入')
          this.InfoRow('跨设备同步（HongGuo Sync）', '未接入')
          this.InfoRow('后台音频播放', '未实现（已声明权限但无长时任务）')
          Text('同步令牌/账号会话等凭据必须使用系统安全存储（Asset Store Kit / KeyStore 等）；安全存储失败时不降级为 preferences 明文，当前版本不含登录/同步页面。')
            .fontSize(12)
            .fontColor(COLOR_TEXT_MUTED)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACE_L)
        .backgroundColor(COLOR_SURFACE)
        .borderRadius(RADIUS_POSTER)

        // 关于
        Column({ space: SPACE_S }) {
          Text('关于')
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor(COLOR_TEXT_PRIMARY)
          this.InfoRow('应用版本', '0.1.0（源码脚手架）')
          this.InfoRow('核心协议', '1.0（目标版本，未联调）')
          this.InfoRow('同步协议', '1.0（未接入）')
          this.InfoRow('目标系统', 'HarmonyOS NEXT API 12（5.0.0(12)）')
          Text('本客户端为源码脚手架，未编译、未在真机/模拟器验证、未上架，不代表已正式支持 HarmonyOS。实际能力与验收状态见仓库 docs/platform-support-matrix.md。')
            .fontSize(12)
            .fontColor(COLOR_TEXT_MUTED)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACE_L)
        .backgroundColor(COLOR_SURFACE)
        .borderRadius(RADIUS_POSTER)
      }
      .padding({ left: SPACE_L, right: SPACE_L, top: SPACE_M, bottom: SPACE_XL })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(COLOR_CANVAS)
    .scrollBar(BarState.Off)
    .align(Alignment.Top)
  }

  @Builder
  InfoRow(label: string, value: string) {
    Row() {
      Text(label)
        .fontSize(14)
        .fontColor(COLOR_TEXT_SECONDARY)
      Blank()
      Text(value)
        .fontSize(14)
        .fontColor(COLOR_TEXT_PRIMARY)
    }
    .width('100%')
    .constraintSize({ minHeight: 32 })
  }
}
