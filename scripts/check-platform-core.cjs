'use strict';

// 共享核心（src/core）单元测试守卫。
// 仅运行 src/core/__tests__/core-*.test.mjs（由 W1 维护的纯核心测试）；不联网、不弹窗、不触碰其他目录。
// 说明：src/core/__tests__/sync-*.test.mjs 由同步层自己的守卫负责，不在此脚本范围内。
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const relativeDir = 'src/core/__tests__';
const testDir = path.join(root, 'src', 'core', '__tests__');

let entries;
try {
  entries = fs.readdirSync(testDir);
} catch (error) {
  console.error(`FAIL platform core: cannot read ${relativeDir} (${error.message})`);
  process.exit(1);
}

const files = entries.filter(name => /^core-.*\.test\.mjs$/.test(name)).sort();
if (files.length === 0) {
  console.error(`FAIL platform core: no ${relativeDir}/core-*.test.mjs files found`);
  process.exit(1);
}
const relativeFiles = files.map(name => `${relativeDir}/${name}`).join(', ');
const result = spawnSync(process.execPath, ['--test', ...files.map(name => `${relativeDir}/${name}`)], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
});
if (result.error) {
  console.error(`FAIL platform core: unable to spawn node (${result.error.message})`);
  process.exit(1);
}
if (result.status !== 0) {
  const detail = result.status === null ? `signal ${result.signal}` : `exit ${result.status}`;
  console.error(`FAIL platform core: ${files.length} test file(s) reported failures (${detail}): ${relativeFiles}`);
  process.exit(result.status || 1);
}
console.log(`PASS platform core: ${files.length} test file(s) passed (${files.join(', ')})`);
