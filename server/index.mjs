#!/usr/bin/env node
// HongGuo 无头服务端 CLI 入口（纯 Node 22 ESM，无 Electron 依赖）。
// 环境变量：HOST、PORT、HONGGUO_DATA_DIR、HONGGUO_WEB_DIR、HONGGUO_SETUP_KEY、HONGGUO_LOG_LEVEL。
// 启动日志只打印监听地址与目录等非敏感信息，绝不回显 HONGGUO_SETUP_KEY 或其余进程环境。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.mjs';
import { toFailure } from '../src/core/result.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_LEVELS = new Set(['silent', 'error', 'warn', 'info', 'debug']);

function failStartup(message, extra = {}) {
  console.error(JSON.stringify({ level: 'error', msg: 'hongguo-server 启动失败', message, ...extra }));
  process.exit(1);
}

function parsePort(value) {
  if (value === undefined || value === null || value === '') return 8787;
  const text = String(value).trim();
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 0 && port <= 65535 ? port : null;
}

const host = process.env.HOST && process.env.HOST.trim() ? process.env.HOST.trim() : '127.0.0.1';
const port = parsePort(process.env.PORT);
if (port === null) failStartup('PORT 必须是 0-65535 的整数');
const dataDir = path.resolve(process.env.HONGGUO_DATA_DIR || path.join(ROOT_DIR, 'data'));
const webDir = path.resolve(process.env.HONGGUO_WEB_DIR || path.join(ROOT_DIR, 'dist-web'));
const setupKey = process.env.HONGGUO_SETUP_KEY || '';
const rawLogLevel = (process.env.HONGGUO_LOG_LEVEL || 'info').trim().toLowerCase();
const logLevel = LOG_LEVELS.has(rawLogLevel) ? rawLogLevel : 'info';

let app;
try {
  app = createApp({ dataDir, webDir, setupKey, logLevel });
} catch (error) {
  const safe = toFailure(error, { code: 'INTERNAL', source: 'server' });
  failStartup(safe.error.message, { code: safe.error.code });
}

let started;
try {
  started = await app.start({ host, port });
} catch (error) {
  const safe = toFailure(error, { code: 'INTERNAL', source: 'server' });
  failStartup(safe.error.message, { code: safe.error.code });
}

console.log(JSON.stringify({
  level: 'info',
  msg: 'hongguo-server listening',
  url: started.url,
  host: started.host,
  port: started.port,
  dataDir,
  webDir,
  logLevel,
  pid: process.pid,
}));

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(JSON.stringify({ level: 'info', msg: 'hongguo-server shutting down', signal }));
  const force = setTimeout(() => process.exit(0), 10000);
  force.unref?.();
  try {
    await app.close();
  } catch {
    // 关闭阶段的错误不影响退出码；不输出可能含敏感信息的异常细节。
  } finally {
    clearTimeout(force);
    process.exit(0);
  }
}

process.on('SIGTERM', () => { shutdown('SIGTERM'); });
process.on('SIGINT', () => { shutdown('SIGINT'); });
process.on('unhandledRejection', (reason) => {
  const safe = toFailure(reason, { code: 'INTERNAL', source: 'server' });
  console.error(JSON.stringify({ level: 'error', msg: 'unhandledRejection', code: safe.error.code, message: safe.error.message }));
});
process.on('uncaughtException', (error) => {
  const safe = toFailure(error, { code: 'INTERNAL', source: 'server' });
  console.error(JSON.stringify({ level: 'error', msg: 'uncaughtException', code: safe.error.code, message: safe.error.message }));
  process.exit(1);
});
