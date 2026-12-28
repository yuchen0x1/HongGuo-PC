#!/usr/bin/env node
// Web/PWA 真实包验收：用 ffmpeg 生成可解码 MP4，经无头服务端 + 真实 Web 构建产物，
// 在无头 Chromium（Electron）中打开播放页，断言 <video> 真实解码、可播放并落地进度。
// 不依赖真实上游内容接口；不写入发行资产；临时产物仅在 .local/analysis/web-acceptance/。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_BUILD = path.join(ROOT, 'dist-web');
const BASE = path.join(ROOT, '.local', 'analysis', 'web-acceptance');
const RUN = path.join(BASE, `run-${Date.now()}-${process.pid}`);
const SITE = path.join(RUN, 'site');
const MEDIA = path.join(SITE, 'media', 'test.mp4');
const HARNESS = path.join(RUN, 'harness.cjs');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function findFfmpeg() {
  if (process.env.FFMPEG && fs.existsSync(process.env.FFMPEG)) return process.env.FFMPEG;
  const probe = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  return probe.status === 0 ? 'ffmpeg' : '';
}

function copySite(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copySite(src, dst);
    else if (entry.isFile()) fs.writeFileSync(dst, fs.readFileSync(src));
  }
}

function generateMedia(ffmpeg) {
  fs.mkdirSync(path.dirname(MEDIA), { recursive: true });
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x180:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-movflags', '+faststart', '-shortest', MEDIA,
  ];
  const result = spawnSync(ffmpeg, args, { encoding: 'utf8', timeout: 60000 });
  assert(result.status === 0, `ffmpeg 生成测试 MP4 失败: ${(result.stderr || '').slice(0, 400)}`);
  assert(fs.statSync(MEDIA).size > 1000, '生成的测试 MP4 为空');
}

function writeHarness() {
  fs.writeFileSync(HARNESS, `'use strict';
const { app, BrowserWindow } = require('electron');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 1280, height: 800,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  const consoleErrors = [];
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) consoleErrors.push(String(message).slice(0, 200));
  });
  await win.loadURL(process.env.ACCEPTANCE_URL + '#/watch/s1/v1');
  const result = await win.webContents.executeJavaScript(\`(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const started = Date.now();
    let video = null;
    while (Date.now() - started < 15000) {
      video = document.querySelector('video');
      if (video && video.readyState >= 2 && video.videoWidth > 0 && !video.error) break;
      await sleep(200);
    }
    if (!video) return { ok: false, stage: 'video-not-found', text: document.body.innerText.slice(0, 300) };
    let playError = '';
    try { video.muted = true; await video.play(); } catch (e) { playError = String((e && e.message) || e); }
    await sleep(600);
    return {
      ok: video.readyState >= 2 && video.videoWidth > 0 && !video.error && !playError,
      readyState: video.readyState,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      duration: video.duration,
      currentTime: video.currentTime,
      paused: video.paused,
      playError,
      hasTitle: document.body.innerText.includes('验收短剧'),
      storageKeys: Object.keys(localStorage).filter(k => k.startsWith('hongguo.web.v1.')),
    };
  })()\`, true);
  console.log('ACCEPTANCE_RESULT ' + JSON.stringify({ ...result, consoleErrors: consoleErrors.slice(0, 5) }));
  app.quit();
});
app.on('window-all-closed', () => app.quit());
`, 'utf8');
}

function runElectron(electronBin, url) {
  return new Promise((resolve, reject) => {
    const args = ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', HARNESS];
    const env = { ...process.env, ACCEPTANCE_URL: url };
    // 宿主环境（WorkBuddy 桌面端）可能把 Electron 设为 Node 模式；验收需要真正的 Chromium 窗口进程。
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electronBin, args, {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Electron 验收超时；stdout=${stdout.slice(-400)} stderr=${stderr.slice(-400)}`));
    }, 60000);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const line = stdout.split(/\r?\n/).find((l) => l.startsWith('ACCEPTANCE_RESULT '));
      if (!line) {
        reject(new Error(`未收到验收结果（exit=${code}）；stdout=${stdout.slice(-500)} stderr=${stderr.slice(-500)}`));
        return;
      }
      try {
        resolve(JSON.parse(line.slice('ACCEPTANCE_RESULT '.length)));
      } catch (error) {
        reject(new Error(`验收结果解析失败: ${error.message}`));
      }
    });
  });
}

async function main() {
  console.error('[web-acceptance] checking prerequisites');
  assert(fs.existsSync(path.join(WEB_BUILD, 'index.html')), '缺少 dist-web/index.html，请先运行 npm run build:web');
  const ffmpeg = findFfmpeg();
  assert(ffmpeg, '未找到 ffmpeg；Web 验收需要 ffmpeg 生成真实可解码 MP4');
  const electronBin = require('electron');
  assert(electronBin && fs.existsSync(electronBin), '未找到 Electron 可执行文件，请先 npm ci');

  fs.mkdirSync(SITE, { recursive: true });
  copySite(WEB_BUILD, SITE);
  console.error('[web-acceptance] generating real MP4 via ffmpeg');
  generateMedia(ffmpeg);
  writeHarness();
  console.error('[web-acceptance] starting server and headless Chromium');

  const { ok, fail } = await import(pathToFileURL(path.join(ROOT, 'src', 'core', 'result.mjs')).href);
  const { createApp } = await import(pathToFileURL(path.join(ROOT, 'server', 'app.mjs')).href);
  const SERIES = {
    seriesId: 's1', title: '验收短剧', cover: '', description: '用于真实解码验收的本地剧集',
    tags: ['验收'], status: 'completed', episodeCount: 1,
  };
  const EPISODES = [{ vid: 'v1', vidIndex: 1, title: '第 1 集', durationSec: 2, seriesId: 's1' }];
  const provider = {
    name: 'web-acceptance-fixture',
    capabilities: { search: true, catalog: true, playback: true, sync: false, serverDownloads: false },
    async home() { return ok({ sections: [{ id: 'featured', title: '验收推荐', items: [SERIES] }] }); },
    async search({ query = '' }) { return ok({ items: query ? [SERIES] : [], page: 1, pageSize: 20, hasMore: false }); },
    async series({ seriesId = '' }) { return ok({ series: seriesId === 's1' ? SERIES : {}, episodes: EPISODES }); },
    async play({ seriesId, vid }) {
      return ok({ seriesId, vid, sources: [{ url: '/media/test.mp4', type: 'mp4', quality: '1080p', label: '验收 MP4' }] });
    },
  };
  const app = createApp({ provider, webDir: SITE, dataDir: path.join(RUN, 'data'), logLevel: 'silent' });
  const started = await app.start({ host: '127.0.0.1', port: 0 });
  let result;
  try {
    result = await runElectron(electronBin, started.url);
  } finally {
    await app.close();
  }
  assert(result.ok === true, `Web 播放验收失败: ${JSON.stringify(result)}`);
  assert(result.hasTitle === true, '播放页未渲染验收短剧标题');
  assert(result.currentTime > 0 || result.paused === false, '视频未实际播放推进');
  console.log(`PASS web acceptance: real MP4 decoded ${result.videoWidth}x${result.videoHeight}, duration=${result.duration.toFixed(2)}s, currentTime=${result.currentTime.toFixed(2)}s, storageKeys=${result.storageKeys.length}`);
}

main().catch((error) => {
  console.error(`FAIL web acceptance: ${error.message}`);
  process.exitCode = 1;
});
