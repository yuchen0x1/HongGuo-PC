// 平台服务端测试辅助（仅测试使用；保留在 .local/analysis 分析目录，不做批量删除）。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createApp } from '../app.mjs';
import { ok } from '../../src/core/result.mjs';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CHECK_ROOT = path.join(ROOT_DIR, '.local', 'analysis', 'platform-server-check');

let runSeq = 0;
export function createRunDir(label) {
  runSeq += 1;
  const name = `${label}-${Date.now().toString(36)}-${process.pid.toString(36)}-${runSeq}-${Math.random().toString(36).slice(2, 8)}`;
  const dir = path.join(CHECK_ROOT, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function writeFixtureFile(root, relativePath, content) {
  const target = path.join(root, ...relativePath.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return target;
}

export const HOME_MARKER = 'HOME_MARKER_7f3a';
export const ASSET_MARKER = 'ASSET_MARKER_91bc';
export const DOTFILE_SECRET = 'DOTFILE_SECRET_should_not_leak';

export function createWebFixture(webDir) {
  fs.mkdirSync(path.join(webDir, 'assets'), { recursive: true });
  writeFixtureFile(webDir, 'index.html', '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>测试首页</title></head><body><div id="app">'
    + HOME_MARKER + '</div><script type="module" src="./assets/app-abc12345.js"></script></body></html>\n');
  writeFixtureFile(webDir, 'assets/app-abc12345.js', `console.log('${ASSET_MARKER}');\n`);
  writeFixtureFile(webDir, 'assets/style-abc12345.css', 'body{color:#111;}\n');
  writeFixtureFile(webDir, 'manifest.webmanifest', '{"name":"HongGuo Test","short_name":"HG","start_url":"./"}\n');
  writeFixtureFile(webDir, '.env', `SECRET_TOKEN=${DOTFILE_SECRET}\n`);
  // 符号链接逃逸：Windows 无权限/开发者模式时可能失败，返回 null 由测试跳过该断言。
  const outside = path.join(path.dirname(webDir), 'outside-secret.txt');
  fs.writeFileSync(outside, 'OUTSIDE_SECRET_should_not_leak\n', 'utf8');
  let symlinkCreated = false;
  try {
    fs.symlinkSync(outside, path.join(webDir, 'escape-link.txt'), 'file');
    symlinkCreated = true;
  } catch {
    symlinkCreated = false;
  }
  return { webDir, outsideSecretPath: outside, symlinkCreated };
}

export function createFakeProvider(handlers = {}) {
  const calls = [];
  const provider = {
    name: 'fake-provider',
    capabilities: { search: true, catalog: true, playback: true, ...(handlers.capabilities || {}) },
    async home(args) {
      calls.push({ method: 'home', args });
      if (handlers.home) return handlers.home(args);
      return ok({ sections: [] });
    },
    async search(args) {
      calls.push({ method: 'search', args });
      if (handlers.search) return handlers.search(args);
      return ok({ items: [], page: args.page, pageSize: 20, hasMore: false });
    },
    async series(args) {
      calls.push({ method: 'series', args });
      if (handlers.series) return handlers.series(args);
      return ok({
        series: {
          seriesId: args.seriesId, title: '示例剧', coverUrl: 'https://example.com/cover.jpg', summary: '简介',
          totalEpisodes: 2, sourceIds: ['fake'], updatedAt: 0,
        },
        episodes: [
          { seriesId: args.seriesId, vid: '1001', vidIndex: 1, title: '第一集', durationSec: 0, access: '', sourceId: 'fake' },
          { seriesId: args.seriesId, vid: '1002', vidIndex: 2, title: '第二集', durationSec: 0, access: '', sourceId: 'fake' },
        ],
      });
    },
    async play(args) {
      calls.push({ method: 'play', args });
      if (handlers.play) return handlers.play(args);
      return ok({
        seriesId: args.seriesId, vid: args.vid,
        sources: [{ url: 'https://media.example/video.mp4', type: 'mp4', quality: args.quality }],
      });
    },
  };
  return { provider, calls };
}

export function createFakeSync(overrides = {}) {
  const state = { calls: [], closeCount: 0 };
  const service = {
    async handle(request) {
      state.calls.push(request);
      if (typeof overrides.handle === 'function') return overrides.handle(request, state);
      if (request.method === 'GET' && request.path === '/health') {
        return { status: 200, body: ok({ service: 'fake-sync', protocolVersion: '1.0', cursor: 0 }) };
      }
      const error = { code: 'NOT_FOUND', message: '未知同步端点', retryable: false };
      return { status: 404, body: { ok: false, error } };
    },
    async close() {
      state.closeCount += 1;
      if (typeof overrides.close === 'function') await overrides.close();
    },
  };
  return { service, state };
}

export async function startTestApp(t, appOptions) {
  const app = createApp(appOptions);
  const started = await app.start({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await app.close(); });
  return { app, ...started, baseUrl: started.url };
}

// 原始 HTTP 请求：用于发送 fetch/URL 会规范化或禁止的路径与请求头（穿越、%00、Authorization/Cookie 日志脱敏）。
export function rawRequest(baseUrl, { method = 'GET', path: rawPath = '/', headers = {}, body } = {}) {
  const target = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      method,
      path: rawPath,
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
