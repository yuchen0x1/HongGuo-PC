#!/usr/bin/env node
/**
 * Web / PWA 客户端检查（W4）：
 *  1) 运行 web/__tests__/*.test.mjs（node --test，纯 Node 单测，不 import React 组件）；
 *  2) 用 Vite CLI 构建 web（输出到 .local/analysis/platform-web-check/dist，--emptyOutDir false 避免清空目录）；
 *  3) 对构建产物与 web 源码做静态断言（PWA 文件、相对资源引用、无 Electron/Node/hls.js 依赖、无内联脚本/内联样式）。
 * 自包含、无网络、无 GUI；失败时非零退出。命名符合 CONTRACTS §9（scripts/check-platform-*.cjs）。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const webDir = path.join(root, 'web');
const testsDir = path.join(webDir, '__tests__');
const outDir = path.join(root, '.local', 'analysis', 'platform-web-check', 'dist');
const failures = [];
const passes = [];

function pass(message) {
  passes.push(message);
  console.log(`PASS  ${message}`);
}

function fail(message) {
  failures.push(message);
  console.error(`FAIL  ${message}`);
}

function check(condition, message) {
  if (condition) pass(message);
  else fail(message);
  return Boolean(condition);
}

function kb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function walkFiles(dir, extensions, output = []) {
  if (!fs.existsSync(dir)) return output;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      walkFiles(full, extensions, output);
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      output.push(full);
    }
  }
  return output;
}

function readPngSize(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(signature)) return null;
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

// ---------------------------------------------------------------------------
// 1. 单元测试
// ---------------------------------------------------------------------------
function runUnitTests() {
  if (!fs.existsSync(testsDir)) {
    fail('缺少 web/__tests__ 目录');
    return;
  }
  const testFiles = fs
    .readdirSync(testsDir)
    .filter((name) => name.endsWith('.test.mjs'))
    .sort();
  if (testFiles.length === 0) {
    fail('web/__tests__ 下没有 *.test.mjs');
    return;
  }
  const result = spawnSync(process.execPath, ['--test', ...testFiles.map((name) => path.join('web', '__tests__', name))], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.status === 0) pass(`单元测试：${testFiles.length} 个测试文件全部通过（node --test）`);
  else fail(`单元测试失败（exit=${result.status}，signal=${result.signal || 'none'}）`);
}

// ---------------------------------------------------------------------------
// 2. 构建
// ---------------------------------------------------------------------------
function runBuild() {
  fs.mkdirSync(outDir, { recursive: true });
  const started = Date.now();
  const result = spawnSync(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'build', '--config', 'web/vite.config.mjs', '--outDir', outDir, '--emptyOutDir', 'false'],
    { cwd: root, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production' } },
  );
  if (result.status !== 0) {
    fail(`Vite 构建失败（exit=${result.status}，signal=${result.signal || 'none'}）`);
    return false;
  }
  pass(`Vite 构建成功（${Date.now() - started} ms，输出目录 .local/analysis/platform-web-check/dist）`);
  return true;
}

// ---------------------------------------------------------------------------
// 3. 静态断言
// ---------------------------------------------------------------------------
function checkConfig() {
  const configPath = path.join(webDir, 'vite.config.mjs');
  if (!check(fs.existsSync(configPath), 'web/vite.config.mjs 存在')) return;
  const text = fs.readFileSync(configPath, 'utf8');
  check(/base:\s*'\.\/'/.test(text), "vite 配置 base 为 './'");
  check(/outDir:\s*'\.\.\/dist-web'/.test(text), "vite 配置 build.outDir 为 '../dist-web'");
  check(/port:\s*5174/.test(text) && /strictPort:\s*true/.test(text), 'vite 配置 dev server 端口 5174 且 strictPort');
  check(text.includes("'/api'") && text.includes('HONGGUO_API_TARGET') && text.includes('http://127.0.0.1:8787'), 'vite 配置 /api 代理（默认 127.0.0.1:8787，可用 HONGGUO_API_TARGET 覆盖）');
  check(/defineConfig/.test(text) && /@vitejs\/plugin-react/.test(text), 'vite 配置使用 defineConfig + @vitejs/plugin-react');
}

function checkSourceBoundaries() {
  const sourceFiles = walkFiles(path.join(webDir, 'src'), ['.mjs', '.jsx', '.js', '.css']);
  sourceFiles.push(path.join(webDir, 'index.html'), path.join(webDir, 'public', 'sw.js'));
  const rules = [
    { name: 'electronAPI', pattern: /electronAPI/ },
    { name: "from 'electron'", pattern: /\bfrom\s+['"]electron['"]/ },
    { name: "require('electron')", pattern: /\brequire\s*\(\s*['"]electron['"]\s*\)/ },
    { name: 'node: 内置模块导入', pattern: /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)['"]node:/ },
    { name: '第三方 HLS 解析库', pattern: /hls\.js/i },
    { name: '内联 style 属性', pattern: /\bstyle=\{\{/ },
  ];
  const violations = [];
  for (const file of sourceFiles) {
    if (!fs.existsSync(file)) continue;
    const content = fs.readFileSync(file, 'utf8');
    for (const rule of rules) {
      if (rule.pattern.test(content)) violations.push(`${path.relative(root, file)} → ${rule.name}`);
    }
  }
  check(violations.length === 0, `web 源码无 Electron / Node 内置模块 / 第三方 HLS 库 / 内联样式（扫描 ${sourceFiles.length} 个文件）`);
  for (const violation of violations) console.error(`      ${violation}`);

  const html = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
  check(/<html[^>]*\slang="zh-CN"/.test(html), 'web/index.html lang="zh-CN"');
  check(/viewport-fit=cover/.test(html) && /name="viewport"/.test(html), 'web/index.html viewport 含 viewport-fit=cover');
  check(/name="theme-color"/.test(html) && /name="description"/.test(html), 'web/index.html 含 theme-color 与 description');
  check(/<link[^>]+rel="manifest"[^>]+href="\.\/manifest\.webmanifest"/.test(html), 'web/index.html 引用 ./manifest.webmanifest');
  const scriptTags = html.match(/<script\b[^>]*>/gi) || [];
  check(scriptTags.length > 0 && scriptTags.every((tag) => /\bsrc=/.test(tag)), 'web/index.html 不含内联脚本（所有 script 都带 src）');
  check(!/\son[a-z]+\s*=/i.test(html), 'web/index.html 不含内联事件属性');
}

function checkManifest() {
  const manifestPath = path.join(outDir, 'manifest.webmanifest');
  if (!check(fs.existsSync(manifestPath), '产物包含 manifest.webmanifest')) return;
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    fail(`manifest.webmanifest 不是合法 JSON：${error.message}`);
    return;
  }
  check(typeof manifest.name === 'string' && manifest.name.length > 0, 'manifest 含 name');
  check(typeof manifest.short_name === 'string' && manifest.short_name.length > 0, 'manifest 含 short_name');
  check(manifest.start_url === './', "manifest start_url 为 './'");
  check(manifest.display === 'standalone', "manifest display 为 'standalone'");
  check(/^#[0-9a-f]{6}$/i.test(manifest.background_color || '') && /^#[0-9a-f]{6}$/i.test(manifest.theme_color || ''), 'manifest 含 background_color 与 theme_color');
  const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
  check(icons.length >= 2, `manifest 至少包含 2 个图标（实际 ${icons.length}）`);
  let iconsOk = true;
  for (const icon of icons) {
    if (!icon || typeof icon.src !== 'string' || !icon.src.startsWith('./')) {
      iconsOk = false;
      fail(`manifest 图标 src 必须为相对路径：${JSON.stringify(icon && icon.src)}`);
      continue;
    }
    const iconPath = path.join(outDir, icon.src.replace(/^\.\//, ''));
    if (!fs.existsSync(iconPath)) {
      iconsOk = false;
      fail(`manifest 图标文件缺失：${icon.src}`);
      continue;
    }
    const size = readPngSize(fs.readFileSync(iconPath));
    const expected = String(icon.sizes || '').split('x');
    if (!size || String(size.width) !== expected[0] || String(size.height) !== expected[1]) {
      iconsOk = false;
      fail(`图标 ${icon.src} 尺寸不符（期望 ${icon.sizes}，实际 ${size ? `${size.width}x${size.height}` : '非 PNG'}）`);
    }
  }
  if (iconsOk && icons.length > 0) pass('manifest 图标均为合法 PNG 且尺寸与声明一致');
  check(icons.some((icon) => icon && /maskable/.test(String(icon.purpose || ''))), 'manifest 含 maskable 图标');
}

function checkServiceWorker() {
  const swPath = path.join(outDir, 'sw.js');
  if (!check(fs.existsSync(swPath), '产物包含 sw.js')) return;
  const sw = fs.readFileSync(swPath, 'utf8');
  check(/addEventListener\(\s*['"]install['"]/.test(sw), 'sw.js 处理 install（缓存应用外壳）');
  check(/addEventListener\(\s*['"]activate['"]/.test(sw), 'sw.js 处理 activate（清理旧缓存）');
  check(/addEventListener\(\s*['"]fetch['"]/.test(sw), 'sw.js 处理 fetch');
  check(/caches\.delete/.test(sw) && /CACHE_PREFIX/.test(sw), 'sw.js 清理旧版本前缀缓存');
  check(/request\.method\s*!==\s*['"]GET['"]/.test(sw), 'sw.js 只处理 GET 请求');
  check(sw.includes("'/api'") && /url\.pathname\.includes\(\s*['"]\/api\/['"]\s*\)/.test(sw), 'sw.js 明确跳过 /api 请求');
  check(/url\.origin\s*!==\s*self\.location\.origin/.test(sw), 'sw.js 只处理同源请求');
  check(/request\.mode\s*===\s*['"]navigate['"]/.test(sw) && /caches\.match\(INDEX_URL\)/.test(sw), 'sw.js 导航请求 network-first 并回退缓存 index');
  check(/relativePath\.startsWith\(\s*['"]assets\/['"]\s*\)/.test(sw), 'sw.js 对 assets/ 静态资源 cache-first');
  check(/\.\/index\.html/.test(sw) && /\.\/manifest\.webmanifest/.test(sw), 'sw.js 外壳缓存包含 index.html 与 manifest');
}

function checkBuiltHtmlAndBundle() {
  const indexPath = path.join(outDir, 'index.html');
  if (!check(fs.existsSync(indexPath), '产物包含 index.html')) return;
  const html = fs.readFileSync(indexPath, 'utf8');
  check(/<html[^>]*\slang="zh-CN"/.test(html), '构建 index.html 保持 lang="zh-CN"');
  check(/viewport-fit=cover/.test(html), '构建 index.html 保持 viewport-fit=cover');

  const assetRefs = [];
  for (const match of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)) assetRefs.push({ tag: 'script', ref: match[1] });
  for (const match of html.matchAll(/<link\b[^>]*\bhref="([^"]+)"[^>]*>/gi)) {
    if (/\brel="(?:stylesheet|manifest|icon|apple-touch-icon|modulepreload|preload)"/i.test(match[0])) assetRefs.push({ tag: 'link', ref: match[1] });
  }
  const badRefs = assetRefs.filter(({ ref }) => {
    if (/^(?:https?:)?\/\//i.test(ref)) return true;
    return !(ref.startsWith('./') || (ref.startsWith('/') && !ref.startsWith('//')));
  });
  check(assetRefs.length >= 2 && badRefs.length === 0, `构建 index.html 的脚本/样式/图标引用均为同源相对路径（${assetRefs.length} 处）`);
  for (const bad of badRefs) console.error(`      ${bad.tag}: ${bad.ref}`);

  const scriptTags = html.match(/<script\b[^>]*>/gi) || [];
  check(scriptTags.length > 0 && scriptTags.every((tag) => /\bsrc=/.test(tag) && /type="module"/.test(tag)), '构建 index.html 只含外链 module 脚本（无内联脚本）');
  check(!/javascript:/i.test(html) && !/\son[a-z]+\s*=/i.test(html), '构建 index.html 无 javascript: 地址与内联事件属性');
  check(/<link[^>]+rel="manifest"[^>]+href="\.\/manifest\.webmanifest"/.test(html), '构建 index.html 引用 ./manifest.webmanifest');

  const assetsDir = path.join(outDir, 'assets');
  const assets = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : [];
  const jsAssets = assets.filter((name) => name.endsWith('.js'));
  const cssAssets = assets.filter((name) => name.endsWith('.css'));
  check(jsAssets.length > 0, `产物包含 assets/*.js（${jsAssets.join(', ') || '无'}）`);
  check(cssAssets.length > 0, `产物包含 assets/*.css（${cssAssets.join(', ') || '无'}）`);

  let bundle = '';
  for (const name of jsAssets) bundle += fs.readFileSync(path.join(assetsDir, name), 'utf8');
  const bundleRules = [
    { name: 'window.electronAPI', pattern: /window\.electronAPI/ },
    { name: 'require(', pattern: /\brequire\s*\(/ },
    { name: 'node: 内置模块导入', pattern: /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["']node:[a-z_]+/ },
    { name: '第三条 HLS 库全局标记', pattern: /\bHls\.isSupported\b/ },
  ];
  const bundleViolations = bundleRules.filter((rule) => rule.pattern.test(bundle)).map((rule) => rule.name);
  check(bundle.length > 0 && bundleViolations.length === 0, `构建 JS 不含 Electron / require( / node: 导入 / 第三方 HLS 库（${kb(Buffer.byteLength(bundle))}）`);
  for (const name of bundleViolations) console.error(`      命中：${name}`);

  // 关键界面文本存在性（确保构建未丢弃播放限制/兼容性提示）
  check(bundle.includes('当前浏览器不支持原生 HLS 播放'), '构建产物包含原生 HLS 不支持的中文提示');
  check(bundle.includes('浏览器版不提供本地下载'), '构建产物包含“浏览器版不提供本地下载”的如实说明');
  check(bundle.includes('未接入云同步'), '构建产物包含“未接入云同步”的如实说明');

  // 产物清单与大小
  const files = [
    ['index.html', path.join(outDir, 'index.html')],
    ...jsAssets.map((name) => [`assets/${name}`, path.join(assetsDir, name)]),
    ...cssAssets.map((name) => [`assets/${name}`, path.join(assetsDir, name)]),
    ['manifest.webmanifest', path.join(outDir, 'manifest.webmanifest')],
    ['sw.js', path.join(outDir, 'sw.js')],
    ['icons/icon-192.png', path.join(outDir, 'icons', 'icon-192.png')],
    ['icons/icon-512.png', path.join(outDir, 'icons', 'icon-512.png')],
    ['icons/icon-maskable-512.png', path.join(outDir, 'icons', 'icon-maskable-512.png')],
  ];
  for (const [label, file] of files) {
    if (!fs.existsSync(file)) {
      fail(`产物缺失：${label}`);
      continue;
    }
    console.log(`      · ${label.padEnd(32)} ${kb(fs.statSync(file).size)}`);
  }
  check(fs.existsSync(path.join(outDir, 'icons', 'icon-192.png')) && fs.existsSync(path.join(outDir, 'icons', 'icon-512.png')), '产物包含 PWA 图标 icons/icon-192.png 与 icons/icon-512.png');
}

function main() {
  console.log('== check-platform-web: 运行 web 单测 ==');
  runUnitTests();

  console.log('\n== check-platform-web: Vite 构建 web==');
  const built = runBuild();

  console.log('\n== check-platform-web: 静态断言 ==');
  checkConfig();
  checkSourceBoundaries();
  if (built) {
    checkManifest();
    checkServiceWorker();
    checkBuiltHtmlAndBundle();
  }

  console.log('\n== 摘要 ==');
  console.log(`通过 ${passes.length} 项，失败 ${failures.length} 项`);
  if (failures.length > 0) {
    console.error('\n检查未通过：');
    for (const failure of failures) console.error(` - ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log('PASS  check-platform-web：web 单测、Vite 构建、PWA 与边界静态检查全部通过');
}

main();
