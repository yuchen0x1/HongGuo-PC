// CLI 入口（server/index.mjs）测试：环境变量解析、启动日志不含敏感信息、健康检查与优雅退出。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { ROOT_DIR, createRunDir } from './helpers.mjs';

const CLI = path.join(ROOT_DIR, 'server', 'index.mjs');

test('CLI：PORT 非法时以非零退出并输出结构化错误', () => {
  const env = { ...process.env, PORT: 'not-a-port' };
  const result = spawnSync(process.execPath, [CLI], { cwd: ROOT_DIR, env, encoding: 'utf8', timeout: 15000 });
  assert.notEqual(result.status, 0);
  const line = (result.stderr || '').trim().split('\n').pop();
  const record = JSON.parse(line);
  assert.equal(record.level, 'error');
  assert.match(record.message, /PORT/);
});

test('CLI：读取 env 启动、打印监听地址（不含 setup key）、health 200、SIGINT/SIGTERM 优雅退出', async (t) => {
  const dir = createRunDir('cli');
  const dataDir = path.join(dir, 'data');
  const missingWebDir = path.join(dir, 'dist-web-missing');
  const env = {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: '0',
    HONGGUO_DATA_DIR: dataDir,
    HONGGUO_WEB_DIR: missingWebDir,
    HONGGUO_SETUP_KEY: 'CLI_SETUP_SECRET_should_not_be_printed',
    HONGGUO_LOG_LEVEL: 'error',
  };
  const child = spawn(process.execPath, [CLI], { cwd: ROOT_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
  t.after(() => { try { child.kill(); } catch { /* 已退出 */ } });

  const listening = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CLI 启动超时；stdout=${stdout} stderr=${stderr}`)), 15000);
    const onData = () => {
      for (const line of stdout.split('\n')) {
        if (!line.trim()) continue;
        try {
          const record = JSON.parse(line);
          if (record.msg === 'hongguo-server listening') {
            clearTimeout(timer);
            child.stdout.off('data', onData);
            resolve(record);
            return;
          }
        } catch { /* 等待完整行 */ }
      }
    };
    child.stdout.on('data', onData);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`CLI 提前退出 code=${code} signal=${signal} stderr=${stderr}`));
    });
    onData();
  });

  assert.match(listening.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(listening.host, '127.0.0.1');
  assert.ok(Number.isInteger(listening.port) && listening.port > 0);
  assert.equal(listening.dataDir, path.resolve(dataDir));
  assert.equal(listening.webDir, path.resolve(missingWebDir));
  assert.equal(listening.logLevel, 'error');
  assert.equal(listening.setupKey, undefined);
  assert.ok(!stdout.includes('CLI_SETUP_SECRET_should_not_be_printed'), 'stdout 不得回显 setup key');
  assert.ok(!stderr.includes('CLI_SETUP_SECRET_should_not_be_printed'), 'stderr 不得回显 setup key');

  const health = await fetch(`${listening.url}/api/health`);
  assert.equal(health.status, 200);
  const healthJson = await health.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.data.status, 'ok');
  assert.equal(healthJson.data.name, 'hongguo-server');

  const root = await fetch(`${listening.url}/`, { headers: { Accept: 'text/html' } });
  assert.equal(root.status, 503);
  assert.ok((await root.text()).includes('npm run build:web'));

  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  const supportsSignal = process.platform !== 'win32';
  child.kill(supportsSignal ? 'SIGTERM' : 'SIGKILL');
  const exitInfo = await exited;
  if (supportsSignal) {
    assert.equal(exitInfo.code, 0, 'SIGTERM 应优雅退出（exit code 0）');
    assert.ok(stdout.includes('hongguo-server shutting down'));
  }
});
