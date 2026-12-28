// HongGuo HarmonyOS NEXT — 统一结果错误码（对齐 src/core/result.mjs ERROR_CODES）
// 与 JS ERROR_CODES 的 19 个稳定字符串一一对应；原生端不得自造非契约错误码。
// 注意：本文件仅为规则镜像，尚未在 DevEco Studio 编译或运行跨语言夹具。

export enum ERROR_CODES {
  CANCELLED = 'CANCELLED',
  VALIDATION_ERROR = 'VALIDATION_ERROR',
  NOT_FOUND = 'NOT_FOUND',
  CONFLICT = 'CONFLICT',
  NETWORK_ERROR = 'NETWORK_ERROR',
  TIMEOUT = 'TIMEOUT',
  UPSTREAM_ERROR = 'UPSTREAM_ERROR',
  AUTH_REQUIRED = 'AUTH_REQUIRED',
  PERMISSION_DENIED = 'PERMISSION_DENIED',
  RATE_LIMITED = 'RATE_LIMITED',
  UNSUPPORTED = 'UNSUPPORTED',
  CAPABILITY_UNAVAILABLE = 'CAPABILITY_UNAVAILABLE',
  QUALITY_UNAVAILABLE = 'QUALITY_UNAVAILABLE',
  STORAGE_ERROR = 'STORAGE_ERROR',
  SECURE_STORE_UNAVAILABLE = 'SECURE_STORE_UNAVAILABLE',
  PROTOCOL_INCOMPATIBLE = 'PROTOCOL_INCOMPATIBLE',
  NOT_IMPLEMENTED = 'NOT_IMPLEMENTED',
  CURSOR_EXPIRED = 'CURSOR_EXPIRED',
  INTERNAL = 'INTERNAL'
}

/** 与 JS ERROR_CODES 顺序一致，供静态门禁与运行时校验使用。 */
export const ALL_ERROR_CODES: string[] = [
  'CANCELLED',
  'VALIDATION_ERROR',
  'NOT_FOUND',
  'CONFLICT',
  'NETWORK_ERROR',
  'TIMEOUT',
  'UPSTREAM_ERROR',
  'AUTH_REQUIRED',
  'PERMISSION_DENIED',
  'RATE_LIMITED',
  'UNSUPPORTED',
  'CAPABILITY_UNAVAILABLE',
  'QUALITY_UNAVAILABLE',
  'STORAGE_ERROR',
  'SECURE_STORE_UNAVAILABLE',
  'PROTOCOL_INCOMPATIBLE',
  'NOT_IMPLEMENTED',
  'CURSOR_EXPIRED',
  'INTERNAL'
];

const RETRYABLE_CODES: string[] = [
  ERROR_CODES.NETWORK_ERROR,
  ERROR_CODES.TIMEOUT,
  ERROR_CODES.RATE_LIMITED,
  ERROR_CODES.UPSTREAM_ERROR
];

const DEFAULT_MESSAGES: Record<string, string> = {
  'CANCELLED': '操作已取消',
  'VALIDATION_ERROR': '请求参数无效',
  'NOT_FOUND': '请求的内容不存在',
  'CONFLICT': '数据存在冲突',
  'NETWORK_ERROR': '网络连接失败，请检查网络后重试',
  'TIMEOUT': '操作超时，请稍后重试',
  'UPSTREAM_ERROR': '上游服务暂时不可用',
  'AUTH_REQUIRED': '需要登录后继续',
  'PERMISSION_DENIED': '没有执行该操作的权限',
  'RATE_LIMITED': '请求过于频繁，请稍后重试',
  'UNSUPPORTED': '当前平台不支持该功能',
  'CAPABILITY_UNAVAILABLE': '当前设备不提供该能力',
  'QUALITY_UNAVAILABLE': '所选清晰度暂不可用',
  'STORAGE_ERROR': '本地存储读写失败',
  'SECURE_STORE_UNAVAILABLE': '系统安全存储不可用',
  'PROTOCOL_INCOMPATIBLE': '协议版本不兼容',
  'NOT_IMPLEMENTED': '功能尚未实现',
  'CURSOR_EXPIRED': '同步游标已过期，需要重新获取快照',
  'INTERNAL': '操作失败，请稍后重试'
};

/** 把服务端 error.code 映射为契约错误码；未知码回退 INTERNAL（对齐 JS fail）。 */
export function mapErrorCode(raw: string | undefined): ERROR_CODES {
  if (typeof raw === 'string' && ALL_ERROR_CODES.includes(raw)) {
    return raw as ERROR_CODES;
  }
  return ERROR_CODES.INTERNAL;
}

export function isRetryableErrorCode(code: ERROR_CODES): boolean {
  return RETRYABLE_CODES.includes(String(code));
}

export function defaultErrorMessage(code: ERROR_CODES): string {
  return DEFAULT_MESSAGES[String(code)] ?? DEFAULT_MESSAGES['INTERNAL'];
}
