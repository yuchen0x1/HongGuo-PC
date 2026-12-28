// HongGuo HarmonyOS NEXT — EntryAbility（UIAbility 入口）
// 仅负责创建窗口并加载 pages/Index；不在此处申请任何后台长时任务（后台音频尚未实现）。
// 状态：源码脚手架，未编译、未在 DevEco Studio / 真机 / 模拟器运行。

import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';

const DOMAIN: number = 0x0000;
const TAG: string = 'HongGuoEntry';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, 'EntryAbility onCreate');
  }

  onDestroy(): void {
    hilog.info(DOMAIN, TAG, 'EntryAbility onDestroy');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    // 加载首页（pages/Index，已在 resources/base/profile/main_pages.json 声明）。
    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}d', err.code);
        return;
      }
      hilog.info(DOMAIN, TAG, 'pages/Index loaded');
    });
  }

  onWindowStageDestroy(): void {
    hilog.info(DOMAIN, TAG, 'EntryAbility onWindowStageDestroy');
  }

  onForeground(): void {
    // 如需在回前台时刷新资料库，可在此触发（当前由页面 onPageShow 自行刷新）。
  }

  onBackground(): void {
    // 后台音频/长时任务（KEEP_BACKGROUND_RUNNING + backgroundTaskManager）尚未实现：
    // 进入后台时播放器按系统默认策略处理，需在后续专门实现并验证，不在此处伪装后台播放。
  }
}
