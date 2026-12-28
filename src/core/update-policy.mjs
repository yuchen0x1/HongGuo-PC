// 共享核心：更新策略（纯 JS 版本解析/比较与平台适用性判定；不联网、不依赖 semver 包）。
// 支持 "6.55" / "6.56.0" / "v6.56.0" / "V6.56.0-beta.1" / "6.56.0+build"。
// 版本语义遵循 SemVer 2.0.0 的优先级规则（预发布 < 正式版；构建元数据忽略）；1–3 段数字缺省补 0。

export const UPDATE_REASONS = Object.freeze({
  AVAILABLE: 'UPDATE_AVAILABLE',
  UP_TO_DATE: 'UP_TO_DATE',
  INVALID_CURRENT_VERSION: 'INVALID_CURRENT_VERSION',
  NO_RELEASE: 'NO_RELEASE',
  DRAFT_RELEASE: 'DRAFT_RELEASE',
  PRERELEASE_IGNORED: 'PRERELEASE_IGNORED',
  INVALID_RELEASE_VERSION: 'INVALID_RELEASE_VERSION',
  PLATFORM_UNSUPPORTED: 'PLATFORM_UNSUPPORTED',
  ARCH_UNSUPPORTED: 'ARCH_UNSUPPORTED',
  NO_ASSET_FOR_PLATFORM: 'NO_ASSET_FOR_PLATFORM',
});

const PLATFORM_ALIASES = Object.freeze({
  win32: 'windows',
  win: 'windows',
  windows: 'windows',
  windows_nt: 'windows',
  darwin: 'macos',
  mac: 'macos',
  macos: 'macos',
  osx: 'macos',
  macosx: 'macos',
  linux: 'linux',
  linux_x64: 'linux',
  android: 'android',
  ios: 'ios',
  ipados: 'ios',
  iphone: 'ios',
  ipad: 'ios',
  harmony: 'harmonyos',
  harmonyos: 'harmonyos',
  ohos: 'harmonyos',
  web: 'web',
  browser: 'web',
  pwa: 'web',
});

const ARCH_ALIASES = Object.freeze({
  x64: 'x64',
  x86_64: 'x64',
  amd64: 'x64',
  '64-bit': 'x64',
  arm64: 'arm64',
  aarch64: 'arm64',
  arm64e: 'arm64',
  ia32: 'ia32',
  x86: 'ia32',
  i386: 'ia32',
  i686: 'ia32',
  '32-bit': 'ia32',
  arm: 'arm',
  armv7: 'arm',
  armv7l: 'arm',
});

function canonicalPlatform(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return PLATFORM_ALIASES[text] || text;
}

function canonicalArch(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim().toLowerCase();
  return ARCH_ALIASES[text] || text;
}

function parsePrerelease(text) {
  if (!text) return [];
  const parts = [];
  for (const identifier of text.split('.')) {
    if (!identifier) return null;
    if (/^\d+$/.test(identifier)) {
      const numeric = Number(identifier);
      if (!Number.isSafeInteger(numeric)) return null;
      parts.push({ numeric: true, value: numeric, text: identifier });
    } else if (/^[0-9A-Za-z-]+$/.test(identifier)) {
      parts.push({ numeric: false, value: 0, text: identifier });
    } else return null;
  }
  return parts;
}

/**
 * 解析版本号；无效返回 null。
 * @returns {{ major:number, minor:number, patch:number, prerelease:Array<{numeric:boolean,value:number,text:string}>, text:string } | null}
 */
export function parseVersion(input) {
  let text;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) return null;
    text = String(input);
  } else if (typeof input === 'string') {
    text = input.trim();
  } else return null;
  if (!text) return null;
  if (text[0] === 'v' || text[0] === 'V') text = text.slice(1);
  const plus = text.indexOf('+');
  if (plus >= 0) {
    if (plus === text.length - 1) return null; // 空的构建元数据不合法
    text = text.slice(0, plus);
  }
  let prereleaseText = '';
  const dash = text.indexOf('-');
  if (dash >= 0) {
    prereleaseText = text.slice(dash + 1);
    text = text.slice(0, dash);
    if (!prereleaseText) return null; // 空的预发布标识不合法
  }
  if (!/^\d+(\.\d+){0,2}$/.test(text)) return null;
  const numbers = text.split('.').map(part => Number(part));
  if (numbers.length === 0 || numbers.some(number => !Number.isSafeInteger(number))) return null;
  const [major, minor = 0, patch = 0] = numbers;
  const prerelease = parsePrerelease(prereleaseText);
  if (prerelease === null) return null;
  const textValue = `${major}.${minor}.${patch}${prerelease.length ? `-${prereleaseText}` : ''}`;
  return { major, minor, patch, prerelease, text: textValue };
}

function toParsed(value) {
  if (value && typeof value === 'object' && Number.isSafeInteger(value.major) && Number.isSafeInteger(value.minor) && Number.isSafeInteger(value.patch)) {
    return value;
  }
  return parseVersion(value);
}

function compareParsed(left, right) {
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
  }
  const leftPre = Array.isArray(left.prerelease) ? left.prerelease : [];
  const rightPre = Array.isArray(right.prerelease) ? right.prerelease : [];
  if (leftPre.length === 0 && rightPre.length === 0) return 0;
  if (leftPre.length === 0) return 1;
  if (rightPre.length === 0) return -1;
  const length = Math.max(leftPre.length, rightPre.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftPre[index];
    const b = rightPre[index];
    if (!a) return -1;
    if (!b) return 1;
    if (a.numeric && b.numeric) {
      if (a.value !== b.value) return a.value > b.value ? 1 : -1;
    } else if (a.numeric !== b.numeric) {
      return a.numeric ? -1 : 1;
    } else if (a.text !== b.text) {
      return a.text < b.text ? -1 : 1;
    }
  }
  return 0;
}

/**
 * 比较两个版本：a>b 返回 1，a<b 返回 -1，相等返回 0。
 * 无效版本视为最低（低于任何有效版本）；两者都无效返回 0。
 */
export function compareVersions(a, b) {
  const left = toParsed(a);
  const right = toParsed(b);
  if (!left && !right) return 0;
  if (!left) return -1;
  if (!right) return 1;
  return compareParsed(left, right);
}

/** candidate 是否严格新于 current；candidate 无效返回 false；current 无效而 candidate 有效返回 true。 */
export function isNewerVersion(candidate, current) {
  const parsedCandidate = toParsed(candidate);
  if (!parsedCandidate) return false;
  const parsedCurrent = toParsed(current);
  if (!parsedCurrent) return true;
  return compareParsed(parsedCandidate, parsedCurrent) > 0;
}

/** 规范化版本字符串（'v6.55' → '6.55.0'）；无效返回 null。 */
export function formatVersion(input) {
  const parsed = toParsed(input);
  return parsed ? parsed.text : null;
}

function listMatches(values, target, canonicalize) {
  if (!Array.isArray(values) || values.length === 0) return true;
  if (!target) return true;
  const wanted = canonicalize(target);
  return values.some(value => canonicalize(value) === wanted);
}

function selectAsset(assets, platform, arch) {
  if (!Array.isArray(assets) || assets.length === 0) return { asset: null, reason: '' };
  const targetPlatform = canonicalPlatform(platform);
  const targetArch = canonicalArch(arch);
  let platformScoped = false;
  let archScoped = false;
  let platformMatched = false;
  let archMatched = false;
  let best = null;
  for (const raw of assets) {
    if (!raw || typeof raw !== 'object') continue;
    const assetPlatform = raw.platform === undefined || raw.platform === null ? '' : canonicalPlatform(raw.platform);
    const assetArch = raw.arch === undefined || raw.arch === null ? '' : canonicalArch(raw.arch);
    if (assetPlatform) platformScoped = true;
    if (assetArch) archScoped = true;
    if (assetPlatform && targetPlatform && assetPlatform !== targetPlatform) continue;
    if (assetPlatform && targetPlatform) platformMatched = true;
    if (assetArch && targetArch && assetArch !== targetArch) continue;
    if (assetArch && targetArch) archMatched = true;
    // 优先选择声明得更具体的资产（平台+架构 > 仅平台/架构 > 通用）；同级取最先出现者。
    const score = (assetPlatform && targetPlatform ? 2 : 0) + (assetArch && targetArch ? 1 : 0);
    if (!best || score > best.score) best = { score, asset: raw };
  }
  if (best) return { asset: best.asset, reason: '' };
  if (platformScoped && targetPlatform && !platformMatched) return { asset: null, reason: UPDATE_REASONS.PLATFORM_UNSUPPORTED };
  if (archScoped && targetArch && !archMatched) return { asset: null, reason: UPDATE_REASONS.ARCH_UNSUPPORTED };
  return { asset: null, reason: UPDATE_REASONS.NO_ASSET_FOR_PLATFORM };
}

/**
 * 评估一次更新（纯函数，不发网络请求）。
 * release 形如 GitHub Release：{ tag_name?, version?, draft?, prerelease?, platforms?, architectures?, assets? }。
 * 规则：draft / prerelease 一律忽略；版本无效或不必当前新 → 不可用；平台/架构/资产不匹配 → 不可用并给出原因。
 * @returns {{ available:boolean, version:string|null, reason:string, currentVersion:string|null, asset:object|null }}
 */
export function evaluateUpdate(params = {}) {
  const input = params !== null && typeof params === 'object' ? params : {};
  const current = parseVersion(input.currentVersion);
  const currentText = current ? current.text : null;
  const base = { available: false, version: null, reason: UPDATE_REASONS.NO_RELEASE, currentVersion: currentText, asset: null };
  const release = input.release;
  if (!release || typeof release !== 'object' || Array.isArray(release)) return base;
  if (!current) return { ...base, reason: UPDATE_REASONS.INVALID_CURRENT_VERSION };
  if (release.draft === true) return { ...base, reason: UPDATE_REASONS.DRAFT_RELEASE };
  if (release.prerelease === true) return { ...base, reason: UPDATE_REASONS.PRERELEASE_IGNORED };
  const candidate = parseVersion(release.version ?? release.tag_name ?? release.tag);
  if (!candidate) return { ...base, reason: UPDATE_REASONS.INVALID_RELEASE_VERSION };
  const withVersion = { ...base, version: candidate.text };
  if (compareParsed(candidate, current) <= 0) return { ...withVersion, reason: UPDATE_REASONS.UP_TO_DATE };
  if (!listMatches(release.platforms, input.platform, canonicalPlatform)) {
    return { ...withVersion, reason: UPDATE_REASONS.PLATFORM_UNSUPPORTED };
  }
  if (!listMatches(release.architectures ?? release.archs, input.arch, canonicalArch)) {
    return { ...withVersion, reason: UPDATE_REASONS.ARCH_UNSUPPORTED };
  }
  const { asset, reason } = selectAsset(release.assets, input.platform, input.arch);
  if (reason) return { ...withVersion, reason };
  return { ...withVersion, available: true, reason: UPDATE_REASONS.AVAILABLE, asset };
}
