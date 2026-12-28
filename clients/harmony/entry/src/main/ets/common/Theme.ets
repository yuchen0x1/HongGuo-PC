// HongGuo HarmonyOS NEXT — 视觉/状态常量（语义对齐 DESIGN.md 的 RED CINEMA 令牌）
// 颜色值为近似取值，待设计验收时与桌面版 token 逐项核对；系统资源颜色见 resources/base/element/color.json。
// 状态：源码脚手架，未编译、未在 DevEco Studio / 真机 / 模拟器运行。

// 画布与表面
export const COLOR_CANVAS: string = '#FAF9F7';
export const COLOR_SIDEBAR: string = '#F0EEEB';
export const COLOR_SURFACE: string = '#FFFFFF';
export const COLOR_BORDER: string = '#E4E1DC';

// 文字
export const COLOR_TEXT_PRIMARY: string = '#252523';
export const COLOR_TEXT_SECONDARY: string = '#686661';
export const COLOR_TEXT_MUTED: string = '#77736C';

// 品牌色：珊瑚红只用于选择与主要动作
export const COLOR_BRAND_RED: string = '#C8383D';
export const COLOR_BRAND_RED_HOVER: string = '#AE2B31';
export const COLOR_BRAND_RED_SELECTION: string = '#FAE9E7';

// 状态
export const COLOR_SUCCESS: string = '#33745C';
export const COLOR_DANGER: string = '#BA3438';

// 播放舞台（深炭）
export const COLOR_STAGE: string = '#1A1918';

// 间距（对齐 DESIGN.md：4/8/12/16/20/24/32）
export const SPACE_XS: number = 4;
export const SPACE_S: number = 8;
export const SPACE_M: number = 12;
export const SPACE_L: number = 16;
export const SPACE_XL: number = 24;
export const SPACE_XXL: number = 32;

// 圆角
export const RADIUS_CONTROL: number = 10;
export const RADIUS_POSTER: number = 12;
export const RADIUS_SHEET: number = 16;

// 触屏最小点击区域（vp）
export const MIN_TOUCH_TARGET: number = 44;

// 通用加载阶段（页面用）
export enum LoadPhase {
  IDLE = 'idle',
  LOADING = 'loading',
  READY = 'ready',
  ERROR = 'error'
}
