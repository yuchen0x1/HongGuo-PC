// HongGuo HarmonyOS NEXT — 同步实体 ID 构造
// 与 src/core/models.mjs / CONTRACTS §4 的格式保持一致；原生移植尚未经 conformance/ 夹具验证。

/** 分集键 / 播放进度实体 ID：series:<sid>:episode:<vid> */
export function episodeKey(seriesId: string, vid: string): string {
  return `series:${seriesId}:episode:${vid}`;
}

export function progressEntityId(seriesId: string, vid: string): string {
  return `series:${seriesId}:episode:${vid}`;
}

/** 续播指针（独立于进度，不以最大集号推导）：series:<sid>:resume */
export function resumePointerEntityId(seriesId: string): string {
  return `series:${seriesId}:resume`;
}

/** 收藏/追剧/管理共用稳定键：library:<sid> */
export function libraryEntityId(seriesId: string): string {
  return `library:${seriesId}`;
}

/** 已看记录：watch:<sid>:<vid> */
export function watchEntityId(seriesId: string, vid: string): string {
  return `watch:${seriesId}:${vid}`;
}

/** 用户设置实体（仅白名单字段）。 */
export function settingsEntityId(): string {
  return 'settings:user';
}

/** 设备信息：device:<deviceId>，只能由该设备写入。 */
export function deviceEntityId(deviceId: string): string {
  return `device:${deviceId}`;
}

/** 下载元数据：download:<ownerDeviceId>:<taskId>，仅 owner 设备可写。 */
export function downloadEntityId(ownerDeviceId: string, taskId: string): string {
  return `download:${ownerDeviceId}:${taskId}`;
}
