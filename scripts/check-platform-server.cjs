'use strict';

// 无头服务端检查：运行 server/__tests__/*.test.mjs（node --test，全部走本地回环，不依赖真实上游网络）。
// 自包含、可重复、不弹 GUI、不做批量删除；测试临时文件保留在 .local/analysis/platform-server-check/。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const testDir = path.join(root, 'server', '__tests__');
const files = fs.existsSync(testDir)
  ? fs.readdirSync(testDir).filter(name => name.endsWith('.test.mjs')).sort().map(name => path.join('server', '__tests__', name))
  : [];

if (!files.length) {
  console.error('FAIL platform server: no server/__tests__/*.test.mjs found');
  process.exit(1);
}

// 本地回环必须直连：继承的代理环境变量可能干扰 fetch 到 127.0.0.1。
const childEnv = { ...process.env };
for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete childEnv[name];
childEnv.NO_PROXY = '*';
childEnv.no_proxy = '*';

const result = spawnSync(process.execPath, ['--test', ...files], {
  cwd: root,
  env: childEnv,
  encoding: 'utf8',
  maxBuffer: 32 * 1024 * 1024,
});
const output = `${result.stdout || ''}${result.stderr || ''}`;
process.stdout.write(output);

const passMatch = output.match(/^# pass (\d+)/m);
const failMatch = output.match(/^# fail (\d+)/m);
const testsMatch = output.match(/^# tests (\d+)/m);
const passCount = passMatch ? Number(passMatch[1]) : 0;
const failCount = failMatch ? Number(failMatch[1]) : -1;
const testCount = testsMatch ? Number(testsMatch[1]) : 0;

if (result.error || result.status !== 0 || failCount !== 0 || passCount === 0) {
  console.error(`FAIL platform server: ${files.length} file(s), tests=${testCount}, pass=${passCount}, fail=${failCount}, exit=${result.status}`);
  process.exit(1);
}
console.log(`PASS platform server: ${files.length} file(s), ${passCount}/${testCount} tests passed (node --test, 127.0.0.1 回环，无真实上游依赖)`);
