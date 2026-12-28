'use strict';

// 运行平台服务层（AppServices 契约 + Electron 适配器）的定向单元测试：node --test 仅跑
// src/services/__tests__/*.test.mjs，不依赖网络/Electron GUI，不删除或修改工作区文件。
// 通过时打印 PASS 摘要；任一失败以非零状态退出并原样输出 node --test 日志。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const testDirs = ['src/services/__tests__'];
const files = [];
for (const dir of testDirs) {
  const absolute = path.join(root, dir);
  if (!fs.existsSync(absolute)) continue;
  for (const name of fs.readdirSync(absolute).sort()) {
    if (name.endsWith('.test.mjs')) files.push(path.posix.join(dir, name));
  }
}

if (!files.length) {
  console.error('FAIL platform services: no test files matched src/services/__tests__/*.test.mjs');
  process.exit(1);
}

const env = { ...process.env };
for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete env[name];
env.NO_PROXY = '*';
env.no_proxy = '*';

const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
  cwd: root,
  encoding: 'utf8',
  env,
  maxBuffer: 32 * 1024 * 1024,
});
const output = `${result.stdout || ''}${result.stderr || ''}`;
const count = pattern => {
  const match = pattern.exec(output);
  return match ? Number(match[1]) : null;
};
const total = count(/^# tests (\d+)/m);
const passed = count(/^# pass (\d+)/m);
const failed = count(/^# fail (\d+)/m);

if (result.error) {
  console.error(`FAIL platform services: could not spawn node --test (${result.error.message})`);
  process.exit(1);
}
if (result.status !== 0 || failed === null || failed > 0 || total === null || total === 0) {
  process.stderr.write(output);
  console.error(`FAIL platform services: ${result.status ?? result.signal} (files: ${files.join(', ')})`);
  process.exit(result.status || 1);
}

console.log(`PASS platform services: ${files.length} test file(s), ${total} tests, ${passed} passed, 0 failed (node --test)`);
