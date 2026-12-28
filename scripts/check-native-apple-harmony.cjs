#!/usr/bin/env node
// 静态结构检查：Apple（iOS/tvOS）与 HarmonyOS NEXT 源码脚手架。
// 仅做「文件存在 + JSON/XML 可解析 + 源码关键文本断言」，不编译、不运行、不联网、不弹 GUI。
// 通过本脚本不代表可编译、可安装或可用：static scaffold check only, not compilation。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DOMParser } = require('@xmldom/xmldom');

const root = path.resolve(__dirname, '..');
const clientsDir = path.join(root, 'clients');
const failures = [];
let checksRun = 0;

function check(name, fn) {
  checksRun += 1;
  try {
    fn();
  } catch (error) {
    failures.push(`${name}: ${error && error.message ? error.message : String(error)}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function file(rel) {
  return path.join(root, rel);
}

function exists(rel) {
  return fs.existsSync(file(rel));
}

function read(rel) {
  assert(exists(rel), `缺少文件 ${rel}`);
  return fs.readFileSync(file(rel), 'utf8');
}

function readRequired(rel, minBytes) {
  assert(exists(rel), `缺少必需文件 ${rel}`);
  const stat = fs.statSync(file(rel));
  assert(stat.isFile(), `${rel} 不是文件`);
  assert(stat.size >= (minBytes || 1), `${rel} 内容为空或过小（${stat.size} 字节）`);
  return fs.readFileSync(file(rel), 'utf8');
}

function walk(dirAbs, filter) {
  const out = [];
  if (!fs.existsSync(dirAbs)) return out;
  const stack = [dirAbs];
  while (stack.length) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'build' || entry.name === '.hvigor') continue;
        stack.push(abs);
      } else if (entry.isFile() && filter(abs)) {
        out.push(abs);
      }
    }
  }
  return out.sort();
}

function toPosix(rel) {
  return rel.split(path.sep).join('/');
}

// 去掉 JSON5 / 类 C 风格注释（仅用于文本断言，不把 json5 当 JSON.parse 校验）。
function stripComments(text) {
  let out = '';
  let i = 0;
  let inString = false;
  let quote = '';
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += next || '';
        i += 2;
        continue;
      }
      if (ch === quote) inString = false;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

// MARK: - 必需文件

const REQUIRED = [
  // 共享总览
  'clients/README.md',
  // Apple 共享规则库
  'clients/apple/Package.swift',
  'clients/apple/README.md',
  'clients/apple/Sources/HongGuoCore/Models.swift',
  'clients/apple/Sources/HongGuoCore/EntityIds.swift',
  'clients/apple/Sources/HongGuoCore/SettingsRules.swift',
  'clients/apple/Sources/HongGuoCore/PlaybackRules.swift',
  'clients/apple/Sources/HongGuoCore/SyncOrdering.swift',
  'clients/apple/Tests/HongGuoCoreTests/HongGuoCoreTests.swift',
  // iOS / iPadOS
  'clients/apple/Apps/iOS/README.md',
  'clients/apple/Apps/iOS/Info.plist',
  'clients/apple/Apps/iOS/HongGuoApp.swift',
  'clients/apple/Apps/iOS/RootView.swift',
  'clients/apple/Apps/iOS/HomeView.swift',
  'clients/apple/Apps/iOS/SearchView.swift',
  'clients/apple/Apps/iOS/LibraryView.swift',
  'clients/apple/Apps/iOS/SettingsView.swift',
  'clients/apple/Apps/iOS/SeriesDetailView.swift',
  'clients/apple/Apps/iOS/PlayerView.swift',
  'clients/apple/Apps/iOS/ContentRepository.swift',
  'clients/apple/Apps/iOS/Theme.swift',
  'clients/apple/Apps/iOS/LibraryStore.swift',
  'clients/apple/Apps/iOS/KeychainStore.swift',
  // tvOS
  'clients/apple/Apps/tvOS/README.md',
  'clients/apple/Apps/tvOS/HongGuoTvApp.swift',
  'clients/apple/Apps/tvOS/TVHomeView.swift',
  'clients/apple/Apps/tvOS/TVPlayerView.swift',
  // HarmonyOS NEXT
  'clients/harmony/README.md',
  'clients/harmony/AppScope/app.json5',
  'clients/harmony/AppScope/resources/base/element/string.json',
  'clients/harmony/AppScope/resources/base/element/color.json',
  'clients/harmony/build-profile.json5',
  'clients/harmony/oh-package.json5',
  'clients/harmony/hvigorfile.ts',
  'clients/harmony/entry/build-profile.json5',
  'clients/harmony/entry/oh-package.json5',
  'clients/harmony/entry/hvigorfile.ts',
  'clients/harmony/entry/src/main/module.json5',
  'clients/harmony/entry/src/main/resources/base/element/string.json',
  'clients/harmony/entry/src/main/resources/base/element/color.json',
  'clients/harmony/entry/src/main/resources/base/profile/main_pages.json',
  'clients/harmony/entry/src/main/ets/entryability/EntryAbility.ets',
  'clients/harmony/entry/src/main/ets/common/Theme.ets',
  'clients/harmony/entry/src/main/ets/model/Models.ets',
  'clients/harmony/entry/src/main/ets/model/EntityIds.ets',
  'clients/harmony/entry/src/main/ets/model/PlaybackRules.ets',
  'clients/harmony/entry/src/main/ets/store/LibraryStore.ets',
  'clients/harmony/entry/src/main/ets/services/ContentRepository.ets',
  'clients/harmony/entry/src/main/ets/pages/Index.ets',
  'clients/harmony/entry/src/main/ets/pages/SeriesDetail.ets',
  'clients/harmony/entry/src/main/ets/pages/Player.ets',
];

check('required scaffold files exist', () => {
  const missing = REQUIRED.filter((rel) => !exists(rel));
  assert(missing.length === 0, `缺少 ${missing.length} 个必需文件: ${missing.join(', ')}`);
  for (const rel of REQUIRED) {
    if (rel.endsWith('.md')) {
      assert(read(rel).trim().length > 50, `${rel} 内容过少`);
    } else {
      readRequired(rel, 20);
    }
  }
});

// MARK: - JSON 合法性（仅 .json；json5 用文本断言）

const jsonFiles = [
  ...walk(path.join(clientsDir, 'apple'), (abs) => abs.endsWith('.json')),
  ...walk(path.join(clientsDir, 'harmony'), (abs) => abs.endsWith('.json')),
];

check('all .json files parse as strict JSON', () => {
  assert(jsonFiles.length >= 5, `预期至少 5 个 .json 文件，实际 ${jsonFiles.length}`);
  for (const abs of jsonFiles) {
    const rel = toPosix(path.relative(root, abs));
    try {
      JSON.parse(fs.readFileSync(abs, 'utf8'));
    } catch (error) {
      throw new Error(`${rel} 不是合法 JSON: ${error.message}`);
    }
  }
});

check('Harmony json5 config files are well-formed text (not parsed as JSON)', () => {
  const json5Files = walk(path.join(clientsDir, 'harmony'), (abs) => abs.endsWith('.json5'));
  assert(json5Files.length >= 6, `预期至少 6 个 .json5 文件，实际 ${json5Files.length}`);
  for (const abs of json5Files) {
    const rel = toPosix(path.relative(root, abs));
    const raw = fs.readFileSync(abs, 'utf8');
    const text = stripComments(raw);
    assert(text.includes('{') && text.includes('}'), `${rel} 需要是对象字面量`);
    const depthOpen = (text.match(/\{/g) || []).length;
    const depthClose = (text.match(/\}/g) || []).length;
    assert(depthOpen === depthClose, `${rel} 花括号不配对 (${depthOpen}/${depthClose})`);
    assert(!text.includes('"PRIVATE KEY"'), `${rel} 出现私钥内容`);
  }
});

// MARK: - plist 解析（@xmldom/xmldom）

function parsePlist(rel) {
  const xml = read(rel);
  const errors = [];
  let doc;
  try {
    doc = new DOMParser({
      onError: (level, message) => {
        if (level === 'error' || level === 'fatalError') errors.push(`${level}: ${message}`);
      },
    }).parseFromString(xml, 'text/xml');
  } catch (error) {
    throw new Error(`${rel} XML 解析异常: ${error.message}`);
  }
  assert(doc && doc.documentElement, `${rel} 没有根元素`);
  assert(errors.length === 0, `${rel} XML 错误: ${errors.join('; ')}`);
  assert(doc.documentElement.tagName === 'plist', `${rel} 根元素必须是 plist，实际 ${doc.documentElement.tagName}`);
  const dict = elementChildren(doc.documentElement)[0];
  assert(dict && dict.tagName === 'dict', `${rel} 缺少顶层 dict`);
  return plistDict(dict);
}

function elementChildren(node) {
  const out = [];
  for (let i = 0; i < node.childNodes.length; i += 1) {
    const child = node.childNodes[i];
    if (child.nodeType === 1) out.push(child);
  }
  return out;
}

function plistValue(node) {
  const tag = node.tagName;
  if (tag === 'string') return node.textContent || '';
  if (tag === 'true') return true;
  if (tag === 'false') return false;
  if (tag === 'integer') return Number(node.textContent);
  if (tag === 'real') return Number(node.textContent);
  if (tag === 'array') return elementChildren(node).map(plistValue);
  if (tag === 'dict') return plistDict(node);
  if (tag === 'data') return node.textContent || '';
  throw new Error(`不支持的 plist 标签 <${tag}>`);
}

function plistDict(node) {
  const children = elementChildren(node);
  const out = {};
  for (let i = 0; i < children.length; i += 2) {
    const keyNode = children[i];
    const valueNode = children[i + 1];
    assert(keyNode && keyNode.tagName === 'key', `plist dict 键位置出现 <${keyNode ? keyNode.tagName : 'nothing'}>`);
    assert(valueNode, `plist 键 ${keyNode.textContent} 缺少值`);
    out[keyNode.textContent || ''] = plistValue(valueNode);
  }
  return out;
}

check('iOS Info.plist parses as XML plist and declares only background audio', () => {
  const plist = parsePlist('clients/apple/Apps/iOS/Info.plist');
  const modes = plist.UIBackgroundModes;
  assert(Array.isArray(modes), 'UIBackgroundModes 必须是数组');
  assert(modes.length === 1 && modes[0] === 'audio', `UIBackgroundModes 必须且只能是 ["audio"]，实际 ${JSON.stringify(modes)}`);
  const forbiddenModes = ['voip', 'location', 'fetch', 'processing', 'remote-notification', 'audio-feedback', 'external-accessory', 'bluetooth-central', 'bluetooth-peripheral', 'newsstand-download', 'network-authentication'];
  for (const mode of forbiddenModes) {
    assert(!modes.includes(mode), `UIBackgroundModes 不允许包含 ${mode}`);
  }
  assert(!('AVPictureInPicture' in plist), '不应声明 PiP 相关键');
  assert(plist['NSAppTransportSecurity'] && typeof plist['NSAppTransportSecurity'] === 'object', '缺少 NSAppTransportSecurity');
  const ats = plist['NSAppTransportSecurity'];
  assert(ats.NSAllowsArbitraryLoads !== true, 'NSAllowsArbitraryLoads 不得为 true（禁止全局放开）');
  assert(!('NSAllowsArbitraryLoadsInWebContent' in ats), '不应允许 WebContent 任意加载');
  assert(ats.NSAllowsLocalNetworking === true, '应仅通过 NSAllowsLocalNetworking 允许本地测试网络');
  const forbiddenKeys = [
    'NSUserTrackingUsageDescription',
    'NSCameraUsageDescription',
    'NSMicrophoneUsageDescription',
    'NSLocationWhenInUseUsageDescription',
    'NSLocationAlwaysAndWhenInUseUsageDescription',
    'NSPhotoLibraryUsageDescription',
    'NSPhotoLibraryAddUsageDescription',
    'NSContactsUsageDescription',
    'NSBluetoothAlwaysUsageDescription',
  ];
  for (const key of forbiddenKeys) {
    assert(!(key in plist), `Info.plist 不应包含无关权限说明键 ${key}`);
  }
  assert(!/NSAllowsArbitraryLoads/.test(read('clients/apple/Apps/iOS/Info.plist').replace(/<key>NSAllowsLocalNetworking<\/key>/g, '')), 'Info.plist 文本中不应出现 NSAllowsArbitraryLoads');
  const version = String(plist.CFBundleShortVersionString || '');
  assert(/^\d+\.\d+\.\d+$/.test(version), `CFBundleShortVersionString 应为 x.y.z，实际 ${version}`);
});

// MARK: - Apple Swift 源码断言

const SWIFT_FILES = walk(path.join(clientsDir, 'apple'), (abs) => abs.endsWith('.swift'));
const swiftText = (rel) => read(rel);

check('Apple Swift sources: package, core rules and tests', () => {
  assert(SWIFT_FILES.length >= 18, `Swift 文件数量异常: ${SWIFT_FILES.length}`);
  const pkg = swiftText('clients/apple/Package.swift');
  assert(/swift-tools-version:\s*5\.9/.test(pkg), 'Package.swift 需要 swift-tools-version 5.9');
  assert(pkg.includes('.macOS(.v13)'), 'Package.swift 需要声明 macOS 13');
  assert(pkg.includes('library(name: "HongGuoCore"'), 'Package.swift 需要库产品 HongGuoCore');
  assert(pkg.includes('testTarget(') && pkg.includes('HongGuoCoreTests'), 'Package.swift 需要 testTarget HongGuoCoreTests');
  assert(!pkg.includes('executableTarget'), 'App 不通过 SPM 可执行目标运行');

  const models = swiftText('clients/apple/Sources/HongGuoCore/Models.swift');
  for (const token of ['struct Series', 'struct Episode', 'struct LibraryItem', 'struct PlaybackProgress', 'struct DownloadTask', 'struct UserSettings', 'struct DeviceInfo', 'struct SyncChange', 'enum PlaybackIntent', 'case sample', 'case seek', 'case reset', 'case explicit', 'resetGeneration']) {
    assert(models.includes(token), `Models.swift 缺少 ${token}`);
  }
  assert(models.includes('Codable'), 'Models 需要 Codable');

  const ids = swiftText('clients/apple/Sources/HongGuoCore/EntityIds.swift');
  for (const token of ['"series:\\(seriesId):episode:\\(vid)"', '"series:\\(seriesId):resume"', '"library:\\(seriesId)"', '"watch:\\(seriesId):\\(vid)"', '"settings:user"', '"device:\\(deviceId)"', '"download:\\(ownerDeviceId):\\(taskId)"']) {
    assert(ids.includes(token), `EntityIds.swift 缺少格式 ${token}`);
  }

  const settings = swiftText('clients/apple/Sources/HongGuoCore/SettingsRules.swift');
  for (const key of ['locale', 'theme', 'playback.autoNext', 'playback.defaultQuality', 'playback.volume', 'downloads.quality', 'notifications.enabled']) {
    assert(settings.includes(`"${key}"`), `SettingsRules.swift 缺少可同步白名单键 ${key}`);
  }
  for (const key of ['proxy', 'downloadDirectory', 'windowBounds', 'closeToTray', 'gpuSafeMode', 'zoomFactor', 'trayEnabled', 'deviceLocal']) {
    assert(settings.includes(`"${key}"`), `SettingsRules.swift 缺少设备本地键 ${key}`);
  }
  assert(settings.includes('func applyPatch') && settings.includes('func pickSyncable'), 'SettingsRules 需要 applyPatch 与 pickSyncable');

  const playback = swiftText('clients/apple/Sources/HongGuoCore/PlaybackRules.swift');
  assert(playback.includes('func pickNextEpisode') && playback.includes('func resumePosition'), 'PlaybackRules 需要 pickNextEpisode 与 resumePosition');
  assert(playback.includes('vidIndex'), 'PlaybackRules 必须按 vidIndex 排序');

  const ordering = swiftText('clients/apple/Sources/HongGuoCore/SyncOrdering.swift');
  assert(ordering.includes('func normalizeUpdatedAt') && ordering.includes('func compareOps'), 'SyncOrdering 需要 normalizeUpdatedAt 与 compareOps');
  assert(ordering.includes('deviceId') && ordering.includes('opId'), 'SyncOrdering 总排序需要 deviceId 与 opId');
  assert(ordering.includes('5 * 60_000'), 'SyncOrdering 需要 5 分钟时钟偏差');

  const tests = swiftText('clients/apple/Tests/HongGuoCoreTests/HongGuoCoreTests.swift');
  assert(tests.includes('import XCTest') && tests.includes('@testable import HongGuoCore'), '测试文件需要 XCTest 与 @testable import HongGuoCore');
  for (const token of ['func testEntityIdFormats', 'func testApplyPatchOnlyAppliesValidWhitelistedFields', 'func testPickNextEpisodeOrdersByVidIndexNotString', 'func testResumePositionClamping', 'func testNormalizeUpdatedAt', 'func testCompareOpsTieBreakers']) {
    assert(tests.includes(token), `测试文件缺少 ${token}`);
  }
});

check('iOS sources: tabs/split view, envelope parsing, AVPlayer, Keychain, background audio config', () => {
  const app = swiftText('clients/apple/Apps/iOS/HongGuoApp.swift');
  assert(app.includes('@main'), 'HongGuoApp 需要 @main');
  assert(app.includes('LibraryStore()'), 'HongGuoApp 需要注入 LibraryStore');

  const rootView = swiftText('clients/apple/Apps/iOS/RootView.swift');
  assert(rootView.includes('TabView'), 'RootView 需要 TabView');
  assert(rootView.includes('NavigationSplitView') && rootView.includes('horizontalSizeClass'), 'RootView 需要按 horizontalSizeClass 使用 NavigationSplitView 多栏布局');

  for (const view of ['HomeView.swift', 'SearchView.swift', 'LibraryView.swift', 'SettingsView.swift', 'SeriesDetailView.swift']) {
    const text = swiftText(`clients/apple/Apps/iOS/${view}`);
    assert(text.includes('struct '), `${view} 需要定义视图结构体`);
  }
  const home = swiftText('clients/apple/Apps/iOS/HomeView.swift');
  assert(home.includes('repository.home()') && home.includes('暂无内容'), 'HomeView 需要通过 ContentRepository 加载并处理空态');
  const search = swiftText('clients/apple/Apps/iOS/SearchView.swift');
  assert(search.includes('repository.search(') && search.includes('没有找到相关剧集'), 'SearchView 需要搜索与空态');
  const libraryView = swiftText('clients/apple/Apps/iOS/LibraryView.swift');
  assert(libraryView.includes('library.favoriteItems()') || libraryView.includes('library.favoriteItems'), 'LibraryView 需要读取 LibraryStore 收藏');
  const detail = swiftText('clients/apple/Apps/iOS/SeriesDetailView.swift');
  assert(detail.includes('repository.series(seriesId:') && detail.includes('已看') && detail.includes('未看'), 'SeriesDetailView 需要加载详情并显示已看/未看状态');
  const settingsView = swiftText('clients/apple/Apps/iOS/SettingsView.swift');
  assert(settingsView.includes('applySettingsPatch') && settingsView.includes('未接入'), 'SettingsView 需要写设置并如实显示未接入能力');

  const repo = swiftText('clients/apple/Apps/iOS/ContentRepository.swift');
  assert(repo.includes('protocol ContentRepository'), '需要 ContentRepository 协议');
  assert(repo.includes('HttpContentRepository') && repo.includes('ApiEnvelope'), '需要 HttpContentRepository 与信封类型');
  assert(repo.includes('ok: Bool') && repo.includes('data: T?'), '信封必须解析 { ok, data }');
  assert(repo.includes('/api') || repo.includes('api/catalog/home'), '需要访问 /api');
  assert(repo.includes('sanitize') && repo.includes('[链接已隐藏]'), '错误文案需要脱敏（隐藏 URL）');
  assert(repo.includes('AppConfig') && repo.includes('HONGGUO_API_BASE_URL'), 'baseURL 需要可配置');
  assert(!/print\(|NSLog\(|os_log/.test(repo), 'ContentRepository 不应打印 URL/签名地址');

  const keychain = swiftText('clients/apple/Apps/iOS/KeychainStore.swift');
  for (const api of ['SecItemAdd', 'SecItemCopyMatching', 'SecItemUpdate', 'SecItemDelete']) {
    assert(keychain.includes(api), `KeychainStore 需要使用 ${api}`);
  }
  assert(keychain.includes('kSecClassGenericPassword'), 'KeychainStore 应使用 generic password 条目');
  assert(keychain.includes('kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly'), 'KeychainStore 应限制为仅本设备可访问');
  const keychainCode = stripSwiftComments(keychain);
  assert(!keychainCode.includes('UserDefaults'), 'KeychainStore 不得回退 UserDefaults');
  assert(!/FileManager|write\(to:/.test(keychainCode), 'KeychainStore 不得写入明文文件');

  const store = swiftText('clients/apple/Apps/iOS/LibraryStore.swift');
  assert(store.includes('applicationSupportDirectory'), 'LibraryStore 需要写入 Application Support');
  assert(store.includes('.atomic'), 'LibraryStore 需要原子写');
  assert(store.includes('corrupt') && store.includes('损坏'), 'LibraryStore 需要损坏回退');
  assert(!store.includes('UserDefaults'), 'LibraryStore 不应使用 UserDefaults');
  assert(!/token|password|cookie/i.test(stripSwiftComments(store)), 'LibraryStore 不得保存凭据类字段（注释说明除外）');

  const player = swiftText('clients/apple/Apps/iOS/PlayerView.swift');
  assert(player.includes('AVPlayer') && player.includes('AVPlayerItem'), 'PlayerView 需要 AVPlayer 与 AVPlayerItem');
  assert(player.includes('VideoPlayer(player:'), 'PlayerView 需要 VideoPlayer 封装');
  assert(player.includes('pickNextEpisode') && player.includes('resumePosition'), 'PlayerView 需要使用 pickNextEpisode 与 resumePosition');
  assert(player.includes('AVPlayerItemDidPlayToEndTime'), 'PlayerView 需要观察播放结束');
  assert(player.includes('addPeriodicTimeObserver') && player.includes('seconds: 5'), 'PlayerView 需要每 5 秒保存进度');
  assert(player.includes('.sample') && player.includes('.explicit'), 'PlayerView 需要写入 sample / explicit 意图');
  assert(player.includes('completed: true'), 'PlayerView 播完需要写 completed');
  assert(player.includes('AVAudioSession') && player.includes('.playback'), 'PlayerView 需要配置后台音频会话');
  assert(player.includes('不支持的播放格式'), 'PlayerView 需要明确的不支持格式提示');
  assert(player.includes('observe(\\.status'), 'PlayerView 需要 KVO 观察 AVPlayerItem.status');
  assert(!player.includes('AVPictureInPicture'), 'PlayerView 不应声明或实现 PiP（需单独验证）');

  // 主题令牌语义对齐
  const theme = swiftText('clients/apple/Apps/iOS/Theme.swift');
  assert(/0xC8383D/i.test(theme), 'Theme 需要品牌红 #C8383D');
});

function stripSwiftComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

// MARK: - tvOS 源码断言

check('tvOS sources: 10-foot focus home, focus memory and player remote controls', () => {
  const tvApp = swiftText('clients/apple/Apps/tvOS/HongGuoTvApp.swift');
  assert(tvApp.includes('@main') && tvApp.includes('TVHomeView'), 'HongGuoTvApp 需要 @main 并进入 TVHomeView');
  const home = swiftText('clients/apple/Apps/tvOS/TVHomeView.swift');
  assert(home.includes('@FocusState'), 'TVHomeView 需要使用 @FocusState');
  assert(home.includes('LazyHGrid'), 'TVHomeView 需要使用 LazyHGrid 内容架');
  assert(home.includes('ScrollView(.horizontal'), 'TVHomeView 需要横向滚动内容架');
  assert(home.includes('.focused('), 'TVHomeView 需要 .focused 绑定焦点');
  assert(home.includes('TVFocusMemory') && home.includes('UserDefaults'), 'TVHomeView 需要焦点记忆');
  assert(home.includes('scaleEffect') && home.includes('stroke'), 'TVHomeView 需要清晰的焦点态样式');
  assert(!stripSwiftComments(home).includes('TabView'), 'tvOS 首页不得复用手机 TabView 布局');
  const player = swiftText('clients/apple/Apps/tvOS/TVPlayerView.swift');
  assert(player.includes('AVPlayer') && player.includes('VideoPlayer(player:'), 'TVPlayerView 需要 AVPlayer + VideoPlayer');
  assert(player.includes('pickNextEpisode') && player.includes('onPlayPauseCommand'), 'TVPlayerView 需要切集与遥控器播放/暂停');
  assert(player.includes('快进') && player.includes('快退'), 'TVPlayerView 需要快进/快退控制');
  assert(player.includes('选集'), 'TVPlayerView 需要选集列表');

  const iosReadme = read('clients/apple/Apps/iOS/README.md');
  const tvReadme = read('clients/apple/Apps/tvOS/README.md');
  const appleReadme = read('clients/apple/README.md');
  for (const [name, text] of [['Apps/iOS/README.md', iosReadme], ['Apps/tvOS/README.md', tvReadme], ['apple/README.md', appleReadme]]) {
    assert(text.includes('未编译'), `${name} 必须标注“未编译”`);
    assert(text.includes('源码脚手架'), `${name} 必须标注“源码脚手架”`);
  }
  assert(iosReadme.includes('com.hongguo.app'), 'iOS README 需要说明 bundle id com.hongguo.app');
  assert(iosReadme.includes('Info.plist') && iosReadme.includes('NSAllowsLocalNetworking'), 'iOS README 需要说明 Info.plist 合并与 ATS');
  for (const item of ['后台音频', 'PiP', '离线下载', 'Keychain', 'App Store', '多窗口']) {
    assert(iosReadme.includes(item), `iOS README 后续验证清单缺少 ${item}`);
  }
  assert(tvReadme.includes('com.hongguo.app.tv'), 'tvOS README 需要说明 bundle id');
  assert(tvReadme.includes('地区') || tvReadme.includes('地区可用性'), 'tvOS README 需要说明 App Store 地区待评估');
});

// MARK: - HarmonyOS 源码断言

check('HarmonyOS config: app.json5 / module.json5 / pages / resources', () => {
  const app = stripComments(read('clients/harmony/AppScope/app.json5'));
  assert(app.includes('"bundleName": "com.hongguo.harmony"'), 'app.json5 需要 bundleName com.hongguo.harmony');
  assert(app.includes('"vendor"'), 'app.json5 需要 vendor');
  assert(app.includes('"versionCode"') && app.includes('"versionName"'), 'app.json5 需要版本字段');
  assert(app.includes('"icon": "$media:app_icon"'), 'app.json5 需要图标占位 $media:app_icon');

  const rootProfile = stripComments(read('clients/harmony/build-profile.json5'));
  assert(/"signingConfigs":\s*\[\s*\]/.test(rootProfile), 'build-profile.json5 的 signingConfigs 必须留空（不提交签名）');
  assert(rootProfile.includes('"5.0.0(12)"'), 'build-profile.json5 需要 API 12（5.0.0(12)）版本声明');
  assert(rootProfile.includes('"compatibleSdkVersion"') && rootProfile.includes('"targetSdkVersion"'), '需要 compatibleSdkVersion 与 targetSdkVersion');
  assert(rootProfile.includes('"name": "entry"'), 'modules 需要 entry');
  assert(rootProfile.includes('"runtimeOS": "HarmonyOS"'), 'products 需要 runtimeOS HarmonyOS');

  const rootPkg = stripComments(read('clients/harmony/oh-package.json5'));
  assert(/"dependencies":\s*\{\s*\}/.test(rootPkg), 'oh-package.json5 dependencies 应为空（最小化）');
  const rootHvigor = read('clients/harmony/hvigorfile.ts');
  assert(rootHvigor.includes("import { appTasks } from '@ohos/hvigor-ohos-plugin'"), 'hvigorfile.ts 需要 appTasks 占位');
  const entryHvigor = read('clients/harmony/entry/hvigorfile.ts');
  assert(entryHvigor.includes("import { hapTasks } from '@ohos/hvigor-ohos-plugin'"), 'entry/hvigorfile.ts 需要 hapTasks 占位');
  const entryProfile = stripComments(read('clients/harmony/entry/build-profile.json5'));
  assert(entryProfile.includes('"apiType": "stageMode"'), 'entry build-profile 需要 stageMode');

  const moduleRaw = read('clients/harmony/entry/src/main/module.json5');
  const moduleText = stripComments(moduleRaw);
  assert(moduleText.includes('"type": "entry"'), 'module.json5 需要 type entry');
  assert(moduleText.includes('"EntryAbility"'), 'module.json5 需要 EntryAbility');
  assert(moduleText.includes('"phone"') && moduleText.includes('"tablet"'), 'deviceTypes 需要 phone 与 tablet');
  assert(moduleText.includes('"pages": "$profile:main_pages"'), 'module.json5 需要 pages 指向 main_pages');

  // 权限只能是合理集合（精确等于 INTERNET + KEEP_BACKGROUND_RUNNING）
  const perms = [...moduleText.matchAll(/"name"\s*:\s*"(ohos\.permission\.[A-Z0-9_]+)"/g)].map((m) => m[1]);
  const uniquePerms = [...new Set(perms)].sort();
  assert(JSON.stringify(uniquePerms) === JSON.stringify(['ohos.permission.INTERNET', 'ohos.permission.KEEP_BACKGROUND_RUNNING']),
    `requestPermissions 只能是 [ohos.permission.INTERNET, ohos.permission.KEEP_BACKGROUND_RUNNING]，实际 ${JSON.stringify(uniquePerms)}`);
  assert(moduleRaw.includes('长时任务'), 'module.json5 注释需要说明后台播放需长时任务与审核');
  assert(moduleRaw.includes('backgroundTaskManager'), 'module.json5 注释需要说明长时任务申请（backgroundTaskManager）');

  // main_pages.json → 页面文件存在
  const pages = JSON.parse(read('clients/harmony/entry/src/main/resources/base/profile/main_pages.json'));
  assert(Array.isArray(pages.src) && pages.src.includes('pages/Index'), 'main_pages.json 需要 pages/Index');
  for (const page of pages.src) {
    const rel = `clients/harmony/entry/src/main/ets/${page}.ets`;
    assert(exists(rel), `main_pages.json 声明的页面 ${page} 缺少文件 ${rel}`);
  }

  // 资源引用可解析（$string / $color / $media）
  const appScopeStrings = collectNames('clients/harmony/AppScope/resources/base/element/string.json', 'string');
  const entryStrings = collectNames('clients/harmony/entry/src/main/resources/base/element/string.json', 'string');
  const appScopeColors = collectNames('clients/harmony/AppScope/resources/base/element/color.json', 'color');
  const entryColors = collectNames('clients/harmony/entry/src/main/resources/base/element/color.json', 'color');
  const allStrings = new Set([...appScopeStrings, ...entryStrings]);
  const allColors = new Set([...appScopeColors, ...entryColors]);
  assert(allStrings.has('app_name'), 'AppScope string.json 需要 app_name');
  for (const [label, text, scope] of [['app.json5', app, 'app'], ['module.json5', moduleText, 'entry']]) {
    for (const m of text.matchAll(/\$string:([A-Za-z0-9_]+)/g)) {
      assert(allStrings.has(m[1]), `${label} 引用的 $string:${m[1]} 未在 string.json 中定义`);
    }
    for (const m of text.matchAll(/\$color:([A-Za-z0-9_]+)/g)) {
      assert(allColors.has(m[1]), `${label} 引用的 $color:${m[1]} 未在 color.json 中定义`);
    }
    for (const m of text.matchAll(/\$media:([A-Za-z0-9_]+)/g)) {
      const candidates = [
        file(`clients/harmony/AppScope/resources/base/media/${m[1]}.png`),
        file(`clients/harmony/entry/src/main/resources/base/media/${m[1]}.png`),
      ];
      assert(candidates.some((abs) => fs.existsSync(abs) && fs.statSync(abs).size > 0), `${label} 引用的 $media:${m[1]} 缺少占位资源`);
    }
  }
  // module.json5 引用的 abilities[].name 与 EntryAbility 源文件路径一致
  assert(moduleText.includes('"srcEntry": "./ets/entryability/EntryAbility.ets"'), 'EntryAbility srcEntry 需要指向 ./ets/entryability/EntryAbility.ets');
  assert(exists('clients/harmony/entry/src/main/ets/entryability/EntryAbility.ets'), '缺少 EntryAbility.ets');
});

function collectNames(rel, key) {
  const parsed = JSON.parse(read(rel));
  const list = parsed[key];
  assert(Array.isArray(list), `${rel} 需要 ${key} 数组`);
  const names = [];
  for (const item of list) {
    assert(item && typeof item.name === 'string' && typeof item.value === 'string', `${rel} 的 ${key} 条目需要 name/value`);
    names.push(item.name);
  }
  return names;
}

check('HarmonyOS ETS sources: Tabs, Video/AVPlayer, preferences, entity ids, no plaintext credentials', () => {
  const etsFiles = walk(path.join(clientsDir, 'harmony'), (abs) => abs.endsWith('.ets'));
  assert(etsFiles.length >= 10, `ETS 文件数量异常: ${etsFiles.length}`);
  const index = read('clients/harmony/entry/src/main/ets/pages/Index.ets');
  assert(index.includes('Tabs(') && index.includes('TabContent()'), 'Index.ets 需要使用 Tabs/TabContent');
  assert(index.includes('首页') && index.includes('搜索') && index.includes('资料库') && index.includes('设置'), 'Index.ets 需要四个标签页');
  assert(index.includes('contentRepository.home()') && index.includes('暂无内容'), 'Index.ets 需要首页加载与空态');
  assert(index.includes('contentRepository.search('), 'Index.ets 需要搜索');
  assert(index.includes('正在加载') || index.includes('正在搜索'), 'Index.ets 需要加载态');

  const entryAbility = read('clients/harmony/entry/src/main/ets/entryability/EntryAbility.ets');
  assert(entryAbility.includes("loadContent('pages/Index'"), 'EntryAbility 需要加载 pages/Index');
  assert(entryAbility.includes('onWindowStageCreate'), 'EntryAbility 需要 onWindowStageCreate');

  const player = read('clients/harmony/entry/src/main/ets/pages/Player.ets');
  assert(/\bVideo\s*\(/.test(player) || player.includes('Video({'), 'Player.ets 需要使用 Video 组件');
  assert(player.includes('AVPlayer'), 'Player.ets 注释/骨架需要提及 AVPlayer 备选');
  assert(player.includes('pickNextEpisode') && player.includes('resumePosition'), 'Player.ets 需要使用 pickNextEpisode 与 resumePosition');
  assert(player.includes('handleFinish') && player.includes('PlaybackIntent.EXPLICIT'), 'Player.ets 播完需要写 completed（explicit）');
  assert(player.includes('PlaybackIntent.SAMPLE') && player.includes('5'), 'Player.ets 需要每 5 秒写 sample');
  assert(player.includes('不支持的播放格式'), 'Player.ets 需要不支持格式提示');
  assert(player.includes('TODO(后端起播能力)'), 'Player.ets 需要记录后端起播能力 TODO');
  assert(!player.includes('console.info') && !player.includes('console.log'), 'Player.ets 不应打印播放地址');

  const store = read('clients/harmony/entry/src/main/ets/store/LibraryStore.ets');
  assert(store.includes('@ohos.data.preferences') || store.includes("@kit.ArkData"), 'LibraryStore 需要使用 @ohos.data.preferences');
  assert(store.includes('preferences.getPreferences') && store.includes('flush()'), 'LibraryStore 需要 preferences 读写');
  assert(store.includes('parsePersisted') && store.includes('结构不符'), 'LibraryStore 需要解析函数与损坏/结构不符回退说明');
  assert(store.includes('createEmptyState') && store.includes('catch'), 'LibraryStore 需要损坏回退');
  assert(store.includes('安全存储') && store.includes('不得降级'), 'LibraryStore 注释需要说明凭据只走安全存储且不降级');
  assert(!/console\.(info|log)\(/.test(store), 'LibraryStore 不应打印本地数据');

  const repo = read('clients/harmony/entry/src/main/ets/services/ContentRepository.ets');
  assert(repo.includes('@kit.NetworkKit') && repo.includes('http.createHttp()'), 'ContentRepository 需要使用 @ohos.net.http');
  assert(repo.includes('class Result<T>') && repo.includes('static success') && repo.includes('static failure'), 'ContentRepository 需要 Result 包装');
  assert(repo.includes('RawEnvelope') && repo.includes('envelope.ok === true') && repo.includes('envelope.data'), 'ContentRepository 需要解析 {ok,data} 信封');
  assert(repo.includes('/api/catalog/home') && repo.includes('/api/search') && repo.includes('/series/'), 'ContentRepository 需要访问 /api 端点');
  assert(repo.includes('sanitizeMessage') && repo.includes('[链接已隐藏]'), 'ContentRepository 错误文案需要脱敏');
  assert(repo.includes('setBaseUrl') && repo.includes('DEFAULT_BASE_URL'), 'ContentRepository baseUrl 需要可配置');
  assert(!/console\.(info|log)\(/.test(repo), 'ContentRepository 不应打印 URL/签名地址');

  const ids = read('clients/harmony/entry/src/main/ets/model/EntityIds.ets');
  for (const token of ['`series:${seriesId}:episode:${vid}`', '`series:${seriesId}:resume`', '`library:${seriesId}`', '`watch:${seriesId}:${vid}`', "'settings:user'", '`device:${deviceId}`', '`download:${ownerDeviceId}:${taskId}`']) {
    assert(ids.includes(token), `EntityIds.ets 缺少格式 ${token}`);
  }

  const models = read('clients/harmony/entry/src/main/ets/model/Models.ets');
  for (const cls of ['class Series', 'class Episode', 'class LibraryItem', 'class PlaybackProgress', 'class UserSettings', 'enum PlaybackIntent']) {
    assert(models.includes(cls), `Models.ets 缺少 ${cls}`);
  }
  assert(models.includes('resetGeneration') && models.includes('schemaVersion'), 'Models.ets 需要 resetGeneration 与 schemaVersion');

  const theme = read('clients/harmony/entry/src/main/ets/common/Theme.ets');
  assert(theme.includes('#C8383D') && theme.includes('#FAF9F7'), 'Theme.ets 需要品牌色与画布色令牌');

  const detail = read('clients/harmony/entry/src/main/ets/pages/SeriesDetail.ets');
  assert(detail.includes('contentRepository.series(') && detail.includes('已看') && detail.includes('未看'), 'SeriesDetail 需要加载详情并区分已看/未看');

  const harmonyReadme = read('clients/harmony/README.md');
  assert(harmonyReadme.includes('未编译') && harmonyReadme.includes('源码脚手架'), 'harmony README 需要标注未编译/源码脚手架');
  assert(harmonyReadme.includes('DevEco Studio'), 'harmony README 需要说明 DevEco Studio');
  assert(harmonyReadme.includes('签名') && harmonyReadme.includes('证书'), 'harmony README 需要说明签名/证书不提交');
  for (const item of ['长时任务', '安全存储', 'ArkUI', '上架', 'Android 兼容']) {
    assert(harmonyReadme.includes(item), `harmony README 后续验证/说明缺少 ${item}`);
  }
  assert(!/console\.(info|log)\(/.test(entryAbility) || entryAbility.includes('hilog'), 'EntryAbility 应使用 hilog 而非 console');
});

// MARK: - clients/README.md 总览

check('clients/README.md overview covers all platform paths and scaffold status', () => {
  const readme = read('clients/README.md');
  for (const token of [
    'clients/android/app',
    'clients/android/tv',
    'clients/android/automotive',
    'clients/apple/Apps/iOS',
    'clients/apple/Apps/tvOS',
    'clients/harmony',
    'clients/android/core',
    'clients/apple/Sources/HongGuoCore',
  ]) {
    assert(readme.includes(token), `clients/README.md 缺少平台路径 ${token}`);
  }
  assert(readme.includes('未编译') && readme.includes('未安装') && readme.includes('未实机验证'), 'clients/README.md 需要统一状态“未编译、未安装、未实机验证”');
  assert(readme.includes('源码脚手架'), 'clients/README.md 需要标注源码脚手架');
  assert(readme.includes('智能手表') && readme.includes('不开发'), 'clients/README.md 需要明确智能手表不开发');
  assert(readme.includes('Windows') && readme.includes('Electron'), 'clients/README.md 需要说明 Windows 见仓库根 Electron 应用');
  assert(readme.includes('src/core/sync') && readme.includes('conformance'), 'clients/README.md 需要说明共享协议以 src/core/sync 与 conformance/ 为准');
  assert(readme.includes('尚未') && (readme.includes('一致性验证') || readme.includes('一致性')), 'clients/README.md 需要说明原生移植尚未做一致性验证');
  assert(readme.includes('check-native-apple-harmony.cjs'), 'clients/README.md 需要提及静态检查命令');
});

// MARK: - 禁止项：Electron / Node 代码引用、明文密钥、签名材料

const CODE_EXT = ['.swift', '.plist', '.ets', '.ts', '.json5', '.json'];
const codeFiles = [
  ...walk(path.join(clientsDir, 'apple'), (abs) => CODE_EXT.some((ext) => abs.endsWith(ext))),
  ...walk(path.join(clientsDir, 'harmony'), (abs) => CODE_EXT.some((ext) => abs.endsWith(ext))),
];

check('no Electron / electronAPI / node: references in Apple or Harmony code files', () => {
  assert(codeFiles.length >= 25, `代码文件数量异常: ${codeFiles.length}`);
  for (const abs of codeFiles) {
    const rel = toPosix(path.relative(root, abs));
    const text = fs.readFileSync(abs, 'utf8');
    for (const token of ['Electron', 'electronAPI', 'node:']) {
      assert(!text.includes(token), `${rel} 出现禁止的代码引用 ${token}`);
    }
    assert(!/\brequire\s*\(/.test(text), `${rel} 不应出现 require(...)`);
  }
});

const SECRET_PATTERNS = [
  { name: 'private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'AWS access key', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'generic sk- token', re: /\bsk-[A-Za-z0-9]{20,}/ },
  { name: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}/ },
  { name: 'Google API key', re: /AIza[0-9A-Za-z_-]{30,}/ },
  { name: 'Slack token', re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'literal bearer token', re: /Bearer\s+[A-Za-z0-9._-]{20,}/ },
  { name: 'hardcoded password assignment', re: /\b(?:password|passwd|secret)\s*[:=]\s*["'][^"'\s]{6,}["']/i },
];

check('no plaintext secrets or signing material under clients/', () => {
  const scanFiles = [
    ...walk(path.join(clientsDir, 'apple'), () => true),
    ...walk(path.join(clientsDir, 'harmony'), () => true),
    file('clients/README.md'),
  ];
  for (const abs of scanFiles) {
    const rel = toPosix(path.relative(root, abs));
    assert(!/\.(p12|pfx|jks|keystore|cer|p7b|mobileprovision|key)$/i.test(abs), `${rel} 疑似签名/密钥材料，不应提交`);
    assert(!/\.(png|jpg|jpeg|gif|webp)$/i.test(abs) || rel.includes('clients/harmony/'), `${rel} 不应包含位图资源`);
    if (/\.(png)$/i.test(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    for (const pattern of SECRET_PATTERNS) {
      assert(!pattern.re.test(text), `${rel} 出现疑似明文密钥（${pattern.name}）`);
    }
  }
  assert(!fs.existsSync(file('clients/harmony/build-profile.json5')) || !/"storePassword"\s*:\s*"[^"]+"/.test(read('clients/harmony/build-profile.json5')), '不得提交签名 storePassword');
});

// MARK: - 结果输出

const stats = {
  json: jsonFiles.length,
  swift: SWIFT_FILES.length,
  ets: walk(path.join(clientsDir, 'harmony'), (abs) => abs.endsWith('.ets')).length,
  plist: 1,
};

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`FAIL ${failure}`);
  }
  console.error(`FAIL native-apple-harmony scaffold: ${failures.length} of ${checksRun} checks failed (json=${stats.json}, swift=${stats.swift}, ets=${stats.ets}, plist=${stats.plist})`);
  console.error('static scaffold check only, not compilation');
  process.exit(1);
}

console.log(`PASS native-apple-harmony scaffold: ${checksRun} checks (json=${stats.json}, swift=${stats.swift}, ets=${stats.ets}, plist=${stats.plist}, json5=${walk(path.join(clientsDir, 'harmony'), (abs) => abs.endsWith('.json5')).length})`);
console.log('PASS note: static scaffold check only, not compilation; Apple/Harmony clients remain 未编译、未安装、未实机验证');
process.exit(0);
