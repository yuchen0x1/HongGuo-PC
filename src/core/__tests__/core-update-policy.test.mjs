// 共享核心测试：更新策略（版本解析/比较/平台适用性，src/core/update-policy.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  compareVersions,
  evaluateUpdate,
  formatVersion,
  isNewerVersion,
  parseVersion,
  UPDATE_REASONS,
} from '../update-policy.mjs';

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) freeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

test('parseVersion：支持 6.55 / 6.56.0 / v 前缀 / 预发布 / 构建元数据', () => {
  assert.deepEqual(parseVersion('6.55'), { major: 6, minor: 55, patch: 0, prerelease: [], text: '6.55.0' });
  assert.deepEqual(parseVersion('6.56.0'), { major: 6, minor: 56, patch: 0, prerelease: [], text: '6.56.0' });
  assert.deepEqual(parseVersion('v6.56.0'), { major: 6, minor: 56, patch: 0, prerelease: [], text: '6.56.0' });
  assert.deepEqual(parseVersion(' V7 '), { major: 7, minor: 0, patch: 0, prerelease: [], text: '7.0.0' });
  assert.deepEqual(parseVersion('6'), { major: 6, minor: 0, patch: 0, prerelease: [], text: '6.0.0' });
  assert.deepEqual(parseVersion(6.56), { major: 6, minor: 56, patch: 0, prerelease: [], text: '6.56.0' });
  assert.equal(parseVersion('6.56.0+build.5').text, '6.56.0');
  const pre = parseVersion('v6.57.0-beta.1');
  assert.equal(pre.text, '6.57.0-beta.1');
  assert.equal(pre.prerelease.length, 2);
  assert.deepEqual(pre.prerelease.map(part => part.text), ['beta', '1']);
  assert.equal(pre.prerelease[1].numeric, true);
  assert.equal(pre.prerelease[0].numeric, false);
  assert.equal(parseVersion('6.56.0-rc-1').text, '6.56.0-rc-1');
});

test('parseVersion：非法输入返回 null', () => {
  const invalid = ['', '   ', 'abc', 'v', '1.2.3.4', '1.2.x', '-1.0.0', '1.2.3-', '1.2.3+', '1.2.3-beta..1', '1.2.3-beta_1', '.1.2', '1..2', null, undefined, {}, [], NaN, Infinity, -1, 1.2e21];
  for (const value of invalid) assert.equal(parseVersion(value), null, `expected invalid: ${String(value)}`);
});

test('compareVersions / formatVersion：SemVer 优先级（数字与数值段、预发布、构建元数据）', () => {
  assert.equal(compareVersions('6.55', '6.56'), -1);
  assert.equal(compareVersions('6.56.0', '6.55'), 1);
  assert.equal(compareVersions('v6.56', '6.56.0'), 0);
  assert.equal(compareVersions('6.56.0+build1', '6.56.0+build2'), 0);
  assert.equal(compareVersions('1.0.0', '1.0.0-beta'), 1);
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0-beta'), -1);
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0-beta.10'), -1);
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(compareVersions('1.0.0-1', '1.0.0-alpha'), -1);
  assert.equal(compareVersions('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
  assert.equal(compareVersions('bad', '6.0.0'), -1);
  assert.equal(compareVersions('6.0.0', 'bad'), 1);
  assert.equal(compareVersions('bad', 'also-bad'), 0);
  assert.equal(compareVersions('10.0.0', '9.99.99'), 1);
  assert.equal(formatVersion('v6.55'), '6.55.0');
  assert.equal(formatVersion('nope'), null);
});

test('isNewerVersion：候选更新才为 true，非法输入安全', () => {
  assert.equal(isNewerVersion('6.56.0', '6.55.0'), true);
  assert.equal(isNewerVersion('v6.56', '6.55.0'), true);
  assert.equal(isNewerVersion('6.55.0', '6.55.0'), false);
  assert.equal(isNewerVersion('6.54.0', '6.55.0'), false);
  assert.equal(isNewerVersion('6.56.0-beta.1', '6.55.0'), true);
  assert.equal(isNewerVersion('6.56.0-beta.1', '6.56.0'), false);
  assert.equal(isNewerVersion('garbage', '6.55.0'), false);
  assert.equal(isNewerVersion('6.56.0', 'garbage'), true);
  assert.equal(isNewerVersion('garbage', 'garbage'), false);
});

test('evaluateUpdate：可用更新、已是最新、draft/prerelease 忽略、版本非法', () => {
  const release = freeze({ tag_name: 'v6.56.0', assets: [{ name: 'hongguo-6.56.0.exe' }] });
  const available = evaluateUpdate({ currentVersion: '6.55.0', release, platform: 'win32', arch: 'x64' });
  assert.deepEqual(available, {
    available: true,
    version: '6.56.0',
    reason: UPDATE_REASONS.AVAILABLE,
    currentVersion: '6.55.0',
    asset: release.assets[0],
  });
  assert.equal(available.reason, 'UPDATE_AVAILABLE');

  const upToDate = evaluateUpdate({ currentVersion: '6.56.0', release });
  assert.equal(upToDate.available, false);
  assert.equal(upToDate.reason, 'UP_TO_DATE');
  assert.equal(upToDate.version, '6.56.0');
  const older = evaluateUpdate({ currentVersion: '6.56.0', release: { tag_name: 'v6.55.0' } });
  assert.equal(older.reason, 'UP_TO_DATE');
  const sameTag = evaluateUpdate({ currentVersion: 'v6.56', release: { tag_name: '6.56.0' } });
  assert.equal(sameTag.reason, 'UP_TO_DATE');

  const draft = evaluateUpdate({ currentVersion: '6.55.0', release: { ...release, draft: true } });
  assert.equal(draft.available, false);
  assert.equal(draft.reason, 'DRAFT_RELEASE');
  assert.equal(draft.version, null);
  const prerelease = evaluateUpdate({ currentVersion: '6.55.0', release: { tag_name: 'v6.57.0-beta.1', prerelease: true } });
  assert.equal(prerelease.available, false);
  assert.equal(prerelease.reason, 'PRERELEASE_IGNORED');
});

test('evaluateUpdate：无效输入与版本错误', () => {
  const noRelease = evaluateUpdate({ currentVersion: '6.55.0', release: null });
  assert.equal(noRelease.available, false);
  assert.equal(noRelease.reason, 'NO_RELEASE');
  assert.equal(evaluateUpdate().reason, 'NO_RELEASE');
  assert.equal(evaluateUpdate({ currentVersion: '6.55.0', release: [] }).reason, 'NO_RELEASE');
  const invalidCurrent = evaluateUpdate({ currentVersion: 'not-a-version', release: { tag_name: 'v6.56.0' } });
  assert.equal(invalidCurrent.reason, 'INVALID_CURRENT_VERSION');
  assert.equal(invalidCurrent.currentVersion, null);
  assert.equal(invalidCurrent.available, false);
  const invalidRelease = evaluateUpdate({ currentVersion: '6.55.0', release: { tag_name: 'v6.x' } });
  assert.equal(invalidRelease.reason, 'INVALID_RELEASE_VERSION');
  assert.equal(invalidRelease.version, null);
  const noTag = evaluateUpdate({ currentVersion: '6.55.0', release: {} });
  assert.equal(noTag.reason, 'INVALID_RELEASE_VERSION');
  // release.version 优先于 tag_name
  const explicit = evaluateUpdate({ currentVersion: '6.55.0', release: { version: '6.56.0', tag_name: 'v6.55.0' } });
  assert.equal(explicit.available, true);
});

test('evaluateUpdate：平台/架构适用性与资产匹配', () => {
  const base = { currentVersion: '6.55.0' };
  assert.equal(evaluateUpdate({ ...base, release: { tag_name: 'v6.56.0', platforms: ['linux'] }, platform: 'win32', arch: 'x64' }).reason, 'PLATFORM_UNSUPPORTED');
  assert.equal(evaluateUpdate({ ...base, release: { tag_name: 'v6.56.0', platforms: ['windows', 'macos'] }, platform: 'win32', arch: 'x64' }).available, true);
  assert.equal(evaluateUpdate({ ...base, release: { tag_name: 'v6.56.0', platforms: ['Windows'] }, platform: 'win32' }).available, true);
  assert.equal(evaluateUpdate({ ...base, release: { tag_name: 'v6.56.0', architectures: ['arm64'] }, platform: 'darwin', arch: 'x64' }).reason, 'ARCH_UNSUPPORTED');
  assert.equal(evaluateUpdate({ ...base, release: { tag_name: 'v6.56.0', architectures: ['amd64'] }, platform: 'linux', arch: 'x64' }).available, true);
  assert.equal(evaluateUpdate({ ...base, release: { tag_name: 'v6.56.0', archs: ['aarch64'] }, platform: 'darwin', arch: 'arm64' }).available, true);

  const scoped = freeze({
    tag_name: 'v6.56.0',
    assets: [
      { name: 'win-setup.exe', platform: 'windows', arch: 'x64' },
      { name: 'mac-arm64.dmg', platform: 'macos', arch: 'arm64' },
      { name: 'linux.AppImage', platform: 'linux', arch: 'x64' },
    ],
  });
  const win = evaluateUpdate({ ...base, release: scoped, platform: 'win32', arch: 'x64' });
  assert.equal(win.available, true);
  assert.equal(win.asset.name, 'win-setup.exe');
  const macArm = evaluateUpdate({ ...base, release: scoped, platform: 'darwin', arch: 'arm64' });
  assert.equal(macArm.asset.name, 'mac-arm64.dmg');
  const macIntel = evaluateUpdate({ ...base, release: scoped, platform: 'darwin', arch: 'x64' });
  assert.equal(macIntel.available, false);
  assert.equal(macIntel.reason, 'ARCH_UNSUPPORTED');
  const onlyLinux = evaluateUpdate({ ...base, release: { tag_name: 'v6.56.0', assets: [{ name: 'l', platform: 'linux' }] }, platform: 'win32', arch: 'x64' });
  assert.equal(onlyLinux.available, false);
  assert.equal(onlyLinux.reason, 'PLATFORM_UNSUPPORTED');
  const onlyArm = evaluateUpdate({ ...base, release: { tag_name: 'v6.56.0', assets: [{ name: 'w', platform: 'windows', arch: 'arm64' }] }, platform: 'win32', arch: 'x64' });
  assert.equal(onlyArm.available, false);
  assert.equal(onlyArm.reason, 'ARCH_UNSUPPORTED');
  // 特异性优先：同时存在通用资产与平台资产时选择更具体的平台资产
  const mixed = {
    tag_name: 'v6.56.0',
    assets: [{ name: 'generic' }, { name: 'win-setup.exe', platform: 'windows', arch: 'x64' }],
  };
  const mixedWin = evaluateUpdate({ ...base, release: mixed, platform: 'win32', arch: 'x64' });
  assert.equal(mixedWin.asset.name, 'win-setup.exe');
  // 未声明 platform/arch 评估时不做平台过滤，选择首个通用资产
  const genericFirst = { tag_name: 'v6.56.0', assets: [{ name: 'generic' }, { name: 'linux', platform: 'linux' }] };
  const noTarget = evaluateUpdate({ ...base, release: genericFirst });
  assert.equal(noTarget.available, true);
  assert.equal(noTarget.asset.name, 'generic');
});

test('evaluateUpdate 纯函数：不修改入参、结果确定', () => {
  const release = freeze({ tag_name: 'v6.56.0', draft: false, prerelease: false, assets: [{ name: 'a.exe', platform: 'win32', arch: 'x64', size: 10 }] });
  const params = freeze({ currentVersion: '6.55.0', release, platform: 'win32', arch: 'x64' });
  const first = evaluateUpdate(params);
  const second = evaluateUpdate(params);
  assert.deepEqual(first, second);
  assert.equal(first.asset, release.assets[0]);
  assert.equal(release.tag_name, 'v6.56.0');
  assert.equal(release.assets[0].size, 10);
});
