'use strict';

// HongGuo Sync（W5 / P10 原型）检查入口：
// 用 `node --test` 运行纯同步核心（src/core/__tests__/sync-*.test.mjs）与服务端/e2e（server/sync/__tests__/*.test.mjs），
// 打印 PASS 摘要；任何失败或未发现测试文件则非零退出。
// 自包含、可重复、不联网：测试的临时目录都落在 .local/analysis/platform-sync-check/<随机> 下并自行清理。
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const coreDir = path.join(root, 'src', 'core', '__tests__');
const serverDir = path.join(root, 'server', 'sync', '__tests__');

function listTests(dir, matcher) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => matcher(name))
    .sort()
    .map((name) => path.join(dir, name));
}

const coreTests = listTests(coreDir, (name) => /^sync-.*\.test\.mjs$/.test(name));
const serverTests = listTests(serverDir, (name) => /\.test\.mjs$/.test(name));
const allTests = [...coreTests, ...serverTests];

if (coreTests.length === 0 || serverTests.length === 0) {
  console.error(`FAIL platform sync: 未发现测试文件（core=${coreTests.length}，server=${serverTests.length}）`);
  process.exit(1);
}

const relative = (file) => path.relative(root, file).split(path.sep).join('/');
const startedAt = Date.now();
// 以仓库根为 cwd 运行，测试内路径均相对仓库根解析；经文件路径传参避免 shell 引号差异。
const result = spawnSync(process.execPath, ['--test', ...allTests], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  env: { ...process.env, NODE_OPTIONS: '' },
});
const elapsedMs = Date.now() - startedAt;
const stdout = result.stdout || '';
const stderr = result.stderr || '';
const combined = `${stdout}\n${stderr}`;

function tapCounts(text) {
  const read = (label) => {
    const matches = [...text.matchAll(new RegExp(`^# ${label} (\\d+)$`, 'gm'))];
    return matches.length ? Number(matches[matches.length - 1][1]) : null;
  };
  return { tests: read('tests'), pass: read('pass'), fail: read('fail') };
}

const totals = tapCounts(stdout);
const failedNames = [...stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((match) => match[1]);

if (result.error || result.status !== 0 || totals.tests === null || totals.fail === null || totals.fail > 0) {
  console.error('FAIL platform sync');
  console.error(`  core 测试文件: ${coreTests.map(relative).join(', ')}`);
  console.error(`  server 测试文件: ${serverTests.map(relative).join(', ')}`);
  if (totals.tests !== null) console.error(`  用例: tests=${totals.tests} pass=${totals.pass} fail=${totals.fail}`);
  if (result.error) console.error(`  spawn error: ${result.error.message}`);
  if (typeof result.status === 'number' && result.status !== 0) console.error(`  exit code: ${result.status}`);
  for (const name of failedNames) console.error(`  not ok: ${name}`);
  const tail = combined.trim().split(/\r?\n/).slice(-120).join('\n');
  if (tail) console.error(`--- node --test 输出（末尾 120 行）---\n${tail}`);
  process.exit(1);
}

if (totals.pass !== totals.tests) {
  console.error(`FAIL platform sync: pass(${totals.pass}) !== tests(${totals.tests})`);
  process.exit(1);
}

console.log(
  `PASS platform sync: ${totals.tests} tests passed (${totals.pass}/${totals.tests}, 0 failed) in ${(elapsedMs / 1000).toFixed(1)}s`,
);
console.log(`  core (${coreTests.length} files): ${coreTests.map(relative).join(', ')}`);
console.log(`  server (${serverTests.length} files): ${serverTests.map(relative).join(', ')}`);
