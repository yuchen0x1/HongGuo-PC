#!/usr/bin/env node
'use strict';

// HongGuo Android 系客户端（手机/平板/折叠屏 + Android TV 系 + Android Automotive OS）源码脚手架静态检查。
//
// 重要：这只是静态结构与文本断言（文件存在、XML 可解析、Manifest 声明、版本目录引用一致、
// Kotlin 源码关键符号/禁用词），不是编译、构建、安装或真机验证。本机没有 Android SDK / Gradle / adb。
// 不访问网络、不调用 Gradle、不写任何文件；可重复执行。

const fs = require('node:fs');
const path = require('node:path');
const { DOMParser } = require('@xmldom/xmldom');

const ROOT = path.join(__dirname, '..');
const ANDROID_DIR = path.join(ROOT, 'clients', 'android');
const errors = [];
const fail = (message) => errors.push(message);
const rel = (absPath) => path.relative(ROOT, absPath).split(path.sep).join('/');

const REQUIRED_FILES = [
  // 根工程
  'README.md',
  '.gitignore',
  'settings.gradle.kts',
  'build.gradle.kts',
  'gradle.properties',
  'gradle/libs.versions.toml',
  'gradle/wrapper/gradle-wrapper.properties',
  // core（纯 Kotlin/JVM）
  'core/build.gradle.kts',
  'core/src/main/kotlin/com/hongguo/core/Models.kt',
  'core/src/main/kotlin/com/hongguo/core/EntityIds.kt',
  'core/src/main/kotlin/com/hongguo/core/SettingsRules.kt',
  'core/src/main/kotlin/com/hongguo/core/PlaybackRules.kt',
  'core/src/main/kotlin/com/hongguo/core/SyncEnvelope.kt',
  'core/src/test/kotlin/com/hongguo/core/CoreRulesTest.kt',
  // app（手机/平板/折叠屏）
  'app/build.gradle.kts',
  'app/proguard-rules.pro',
  'app/src/main/AndroidManifest.xml',
  'app/src/main/kotlin/com/hongguo/android/MainActivity.kt',
  'app/src/main/kotlin/com/hongguo/android/ui/theme/Theme.kt',
  'app/src/main/kotlin/com/hongguo/android/player/PlayerScreen.kt',
  'app/src/main/kotlin/com/hongguo/android/playback/PlaybackService.kt',
  'app/src/main/kotlin/com/hongguo/android/playback/PlaybackIdentity.kt',
  'app/src/main/kotlin/com/hongguo/android/data/LibraryStore.kt',
  'app/src/main/kotlin/com/hongguo/android/network/ContentRepository.kt',
  'app/src/test/kotlin/com/hongguo/android/player/PlaybackMediaItemTest.kt',
  'app/src/main/res/values/strings.xml',
  'app/src/main/res/values/themes.xml',
  'app/src/main/res/values/colors.xml',
  'app/src/main/res/xml/backup_rules.xml',
  'app/src/main/res/xml/data_extraction_rules.xml',
  'app/src/main/res/drawable/ic_launcher_background.xml',
  'app/src/main/res/drawable/ic_launcher_foreground.xml',
  'app/src/main/res/drawable/ic_stat_hongguo.xml',
  'app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml',
  'app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml',
  // tv（Android TV / Google TV / Fire TV）
  'tv/build.gradle.kts',
  'tv/proguard-rules.pro',
  'tv/src/main/AndroidManifest.xml',
  'tv/src/main/kotlin/com/hongguo/tv/MainActivity.kt',
  'tv/src/main/kotlin/com/hongguo/tv/TvTheme.kt',
  'tv/src/main/kotlin/com/hongguo/tv/TvHomeScreen.kt',
  'tv/src/main/kotlin/com/hongguo/tv/TvPlayerScreen.kt',
  'tv/src/main/kotlin/com/hongguo/tv/data/TvRepository.kt',
  'tv/src/main/res/values/strings.xml',
  'tv/src/main/res/values/themes.xml',
  'tv/src/main/res/values/colors.xml',
  'tv/src/main/res/drawable/tv_banner.xml',
  'tv/src/main/res/drawable/ic_tv_launcher.xml',
  // automotive（Android Automotive OS）
  'automotive/build.gradle.kts',
  'automotive/proguard-rules.pro',
  'automotive/src/main/AndroidManifest.xml',
  'automotive/src/main/kotlin/com/hongguo/automotive/MainActivity.kt',
  'automotive/src/main/kotlin/com/hongguo/automotive/AutomotivePolicy.kt',
  'automotive/src/main/res/values/strings.xml',
  'automotive/src/main/res/values/themes.xml',
  'automotive/src/main/res/values/colors.xml',
];

const GENERATED_DIRS = new Set(['.gradle', 'build']);
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && GENERATED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const abs = (relPath) => path.join(ANDROID_DIR, ...relPath.split('/'));
const readAndroid = (relPath) => fs.readFileSync(abs(relPath), 'utf8');

// ---------- 1. 文件存在性 ----------

if (!fs.existsSync(ANDROID_DIR)) {
  console.error(`[check-native-android] FAIL: missing directory ${rel(ANDROID_DIR)}`);
  process.exit(1);
}
for (const relPath of REQUIRED_FILES) {
  const full = abs(relPath);
  if (!fs.existsSync(full)) {
    fail(`missing file: clients/android/${relPath}`);
  } else if (fs.statSync(full).size === 0) {
    fail(`empty file: clients/android/${relPath}`);
  }
}

const allFiles = walk(ANDROID_DIR);
for (const full of allFiles) {
  if (/\.(jar|apk|aab|so|dex|png|jpg|jpeg|webp|keystore|jks)$/i.test(full)) {
    fail(`binary/artifact file must not be committed in scaffold: ${rel(full)}`);
  }
}

// ---------- 2. 换行（LF）检查 ----------

for (const full of allFiles) {
  if (!/\.(kt|kts|xml|md|toml|properties|pro|gitignore)$/i.test(full) && path.basename(full) !== '.gitignore') continue;
  // Windows CI 检出会把 LF 转为 CRLF（与 check-routes.cjs 一致）；仅拒绝孤立 CR 与控制字符。
  const text = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
  if (text.includes('\r')) fail(`stray CR line ending found: ${rel(full)}`);
}

// ---------- 3. XML 解析（@xmldom/xmldom） ----------

const xmlDocs = new Map();
const xmlFiles = allFiles.filter((full) => full.toLowerCase().endsWith('.xml'));
for (const full of xmlFiles) {
  const relPath = rel(full);
  const source = fs.readFileSync(full, 'utf8');
  try {
    const parser = new DOMParser({
      errorHandler: (level, message) => {
        throw new Error(`${level}: ${String(message).split('\n')[0]}`);
      },
    });
    const doc = parser.parseFromString(source, 'text/xml');
    if (!doc || !doc.documentElement) {
      fail(`XML has no root element: ${relPath}`);
      continue;
    }
    const parserErrors = Array.from(doc.getElementsByTagName('parsererror'));
    if (parserErrors.length > 0) {
      fail(`XML parsererror element found: ${relPath}`);
      continue;
    }
    xmlDocs.set(relPath, doc);
  } catch (error) {
    fail(`XML not well-formed: ${relPath}: ${error.message}`);
  }
}

const xmlBySuffix = (suffix) => {
  const found = [];
  for (const [relPath, doc] of xmlDocs.entries()) {
    if (relPath.endsWith(suffix)) found.push(doc);
  }
  return found;
};

const attr = (el, name) => (el ? el.getAttribute(name) || '' : '');
const childElements = (node, tagName) =>
  Array.from(node.childNodes).filter((n) => n.nodeType === 1 && (!tagName || n.tagName === tagName));
const docText = (node) => {
  let out = '';
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3 || child.nodeType === 4) out += child.nodeValue || '';
    else if (child.nodeType === 1) out += docText(child);
  }
  return out;
};

function manifestOf(module) {
  return xmlDocs.get(`clients/android/${module}/src/main/AndroidManifest.xml`);
}

function checkAppManifest() {
  const doc = manifestOf('app');
  if (!doc) return;
  const manifest = doc.documentElement;
  if (manifest.tagName !== 'manifest') return fail('app manifest: root element must be <manifest>');
  const perms = childElements(manifest, 'uses-permission').map((el) => attr(el, 'android:name'));
  for (const permission of [
    'android.permission.INTERNET',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
    'android.permission.WAKE_LOCK',
  ]) {
    if (!perms.includes(permission)) fail(`app manifest: missing <uses-permission ${permission}>`);
  }
  const app = childElements(manifest, 'application')[0];
  if (!app) return fail('app manifest: missing <application>');
  if (attr(app, 'android:usesCleartextTraffic') !== 'false') fail('app manifest: android:usesCleartextTraffic must be "false"');
  if (attr(app, 'android:dataExtractionRules') !== '@xml/data_extraction_rules') fail('app manifest: dataExtractionRules should reference @xml/data_extraction_rules');
  if (attr(app, 'android:fullBackupContent') !== '@xml/backup_rules') fail('app manifest: fullBackupContent should reference @xml/backup_rules');

  const activities = childElements(app, 'activity');
  const main = activities.find((a) => attr(a, 'android:name') === '.MainActivity');
  if (!main) fail('app manifest: missing .MainActivity');
  else {
    if (attr(main, 'android:exported') !== 'true') fail('app manifest: .MainActivity must be exported="true"');
    if (attr(main, 'android:resizeableActivity') !== 'true') fail('app manifest: .MainActivity must declare resizeableActivity="true" (tablet/foldable split-screen)');
    const configChanges = attr(main, 'android:configChanges');
    for (const key of ['orientation', 'screenSize', 'screenLayout', 'smallestScreenSize']) {
      if (!configChanges.includes(key)) fail(`app manifest: .MainActivity configChanges missing "${key}"`);
    }
    const filters = childElements(main, 'intent-filter');
    const actions = filters.flatMap((f) => childElements(f, 'action').map((a) => attr(a, 'android:name')));
    const categories = filters.flatMap((f) => childElements(f, 'category').map((c) => attr(c, 'android:name')));
    if (!actions.includes('android.intent.action.MAIN')) fail('app manifest: .MainActivity missing MAIN action');
    if (!categories.includes('android.intent.category.LAUNCHER')) fail('app manifest: .MainActivity missing LAUNCHER category');
  }

  const services = childElements(app, 'service');
  const playback = services.find((s) => attr(s, 'android:name') === '.playback.PlaybackService');
  if (!playback) fail('app manifest: missing .playback.PlaybackService <service>');
  else {
    if (attr(playback, 'android:foregroundServiceType') !== 'mediaPlayback') fail('app manifest: PlaybackService must declare foregroundServiceType="mediaPlayback"');
    if (attr(playback, 'android:exported') === 'true') fail('app manifest: PlaybackService must not be exported');
    const serviceActions = childElements(playback, 'intent-filter').flatMap((f) => childElements(f, 'action').map((a) => attr(a, 'android:name')));
    if (!serviceActions.includes('androidx.media3.session.MediaSessionService')) fail('app manifest: PlaybackService missing MediaSessionService intent action');
  }
}

function checkTvManifest() {
  const doc = manifestOf('tv');
  if (!doc) return;
  const manifest = doc.documentElement;
  const features = childElements(manifest, 'uses-feature');
  const feature = (name) => features.find((f) => attr(f, 'android:name') === name);
  const leanback = feature('android.software.leanback');
  if (!leanback || attr(leanback, 'android:required') !== 'true') fail('tv manifest: android.software.leanback must be required="true"');
  const touch = feature('android.hardware.touchscreen');
  if (!touch || attr(touch, 'android:required') !== 'false') fail('tv manifest: android.hardware.touchscreen must be required="false"');
  if (feature('android.software.picture_in_picture')) fail('tv manifest: should not declare android.software.picture_in_picture');
  const perms = childElements(manifest, 'uses-permission').map((el) => attr(el, 'android:name'));
  if (!perms.includes('android.permission.INTERNET')) fail('tv manifest: missing INTERNET permission');

  const app = childElements(manifest, 'application')[0];
  if (!app) return fail('tv manifest: missing <application>');
  if (attr(app, 'android:usesCleartextTraffic') !== 'false') fail('tv manifest: android:usesCleartextTraffic must be "false"');
  if (!attr(app, 'android:banner')) fail('tv manifest: application must declare android:banner placeholder');
  const main = childElements(app, 'activity').find((a) => attr(a, 'android:name') === '.MainActivity');
  if (!main) return fail('tv manifest: missing .MainActivity');
  if (attr(main, 'android:exported') !== 'true') fail('tv manifest: .MainActivity must be exported="true"');
  const categories = childElements(main, 'intent-filter').flatMap((f) => childElements(f, 'category').map((c) => attr(c, 'android:name')));
  if (!categories.includes('android.intent.category.LEANBACK_LAUNCHER')) fail('tv manifest: .MainActivity missing LEANBACK_LAUNCHER category');
  if (categories.includes('android.intent.category.LAUNCHER')) fail('tv manifest: TV module should not declare phone LAUNCHER category');
}

function checkAutomotiveManifest() {
  const doc = manifestOf('automotive');
  if (!doc) return;
  const manifest = doc.documentElement;
  const features = childElements(manifest, 'uses-feature');
  const auto = features.find((f) => attr(f, 'android:name') === 'android.hardware.type.automotive');
  if (!auto || attr(auto, 'android:required') !== 'true') fail('automotive manifest: android.hardware.type.automotive must be required="true"');
  const app = childElements(manifest, 'application')[0];
  if (!app) return fail('automotive manifest: missing <application>');
  if (attr(app, 'android:usesCleartextTraffic') !== 'false') fail('automotive manifest: android:usesCleartextTraffic must be "false"');
  const activities = childElements(app, 'activity');
  const main = activities.find((a) => attr(a, 'android:name') === '.MainActivity');
  if (!main) return fail('automotive manifest: missing .MainActivity');
  if (attr(main, 'android:exported') !== 'false') fail('automotive manifest: .MainActivity should stay exported="false" until policy/category review');
  const categories = childElements(main, 'intent-filter').flatMap((f) => childElements(f, 'category').map((c) => attr(c, 'android:name')));
  if (categories.length > 0) fail('automotive manifest: .MainActivity must not declare LAUNCHER/other categories before policy review');
  if (childElements(app, 'service').length > 0) fail('automotive manifest: no media service/player expected in automotive scaffold');
}

checkAppManifest();
checkTvManifest();
checkAutomotiveManifest();

// ---------- 4. 资源（strings / themes）与 R.string 引用一致性 ----------

function readStrings(module) {
  const doc = xmlDocs.get(`clients/android/${module}/src/main/res/values/strings.xml`);
  const map = new Map();
  if (!doc) return map;
  for (const el of Array.from(doc.getElementsByTagName('string'))) {
    const name = attr(el, 'name');
    if (name) map.set(name, docText(el));
  }
  return map;
}

const stringsByModule = {
  app: readStrings('app'),
  tv: readStrings('tv'),
  automotive: readStrings('automotive'),
};

for (const [module, map] of Object.entries(stringsByModule)) {
  if (map.size === 0) fail(`${module}: strings.xml has no <string> entries`);
  const hasChinese = Array.from(map.values()).some((value) => /[\u4e00-\u9fff]/.test(value));
  if (!hasChinese) fail(`${module}: strings.xml should contain Chinese (zh-CN) copy`);
}

// 语言与关键文案断言
const appStrings = stringsByModule.app;
for (const [name, expected] of Object.entries({
  app_name: '红果',
  nav_home: '首页',
  nav_search: '搜索',
  nav_library: '资料库',
  nav_settings: '设置',
  playback_channel_name: '红果',
})) {
  if (!String(appStrings.get(name) || '').includes(expected)) fail(`app strings: ${name} should contain "${expected}"`);
}
const tvStrings = stringsByModule.tv;
for (const [name, expected] of Object.entries({
  tv_nav_home: '首页',
  tv_nav_search: '搜索',
  tv_nav_mine: '我的',
})) {
  if (!String(tvStrings.get(name) || '').includes(expected)) fail(`tv strings: ${name} should contain "${expected}"`);
}
const autoStrings = stringsByModule.automotive;
const autoStringsJoined = Array.from(autoStrings.values()).join('\n');
if (!autoStringsJoined.includes('行驶中已暂停视频')) fail('automotive strings: missing driving pause copy "行驶中已暂停视频"');
if (!autoStringsJoined.includes('请驻车后使用')) fail('automotive strings: missing "请驻车后使用"');
if (!autoStringsJoined.includes('驻车视频能力待政策/类别审核接入')) fail('automotive strings: missing parked placeholder copy');

// R.string.<name> 引用必须存在于对应模块的 strings.xml
for (const module of ['app', 'tv', 'automotive']) {
  const ktFiles = allFiles.filter((full) => full.endsWith('.kt') && rel(full).startsWith(`clients/android/${module}/`));
  const declared = stringsByModule[module];
  for (const full of ktFiles) {
    const text = fs.readFileSync(full, 'utf8');
    const matches = text.matchAll(/R\.string\.([A-Za-z0-9_]+)/g);
    for (const match of matches) {
      const name = match[1];
      if (!declared.has(name)) fail(`${rel(full)}: references R.string.${name} which is missing from ${module} strings.xml`);
    }
  }
}

for (const module of ['app', 'tv', 'automotive']) {
  const doc = xmlDocs.get(`clients/android/${module}/src/main/res/values/themes.xml`);
  if (!doc) continue;
  const styles = Array.from(doc.getElementsByTagName('style'));
  const themeStyle = styles.find((el) => attr(el, 'name').startsWith('Theme.'));
  if (!themeStyle) fail(`${module}: themes.xml missing "Theme.*" style`);
  else if (!attr(themeStyle, 'parent').startsWith('android:Theme.')) fail(`${module}: theme should use a platform android:Theme parent (no AppCompat dependency)`);
}

// adaptive icon 与 banner 占位
const launcherIcon = xmlDocs.get('clients/android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml');
if (launcherIcon && launcherIcon.documentElement.tagName !== 'adaptive-icon') fail('app ic_launcher.xml must be <adaptive-icon>');
const tvBanner = xmlDocs.get('clients/android/tv/src/main/res/drawable/tv_banner.xml');
if (tvBanner) {
  const vector = tvBanner.documentElement;
  if (vector.tagName !== 'vector') fail('tv_banner.xml must be a <vector> placeholder');
  if (attr(vector, 'android:width') !== '320dp' || attr(vector, 'android:height') !== '180dp') {
    fail('tv_banner.xml placeholder should be 320dp x 180dp (must be replaced by real 320x180 raster before store submission)');
  }
}

// ---------- 5. Kotlin 源码断言 ----------

const ktFiles = allFiles.filter((full) => full.endsWith('.kt'));
const ktText = new Map(ktFiles.map((full) => [rel(full), fs.readFileSync(full, 'utf8')]));
const moduleKt = (module) =>
  Array.from(ktText.entries())
    .filter(([p]) => p.startsWith(`clients/android/${module}/`))
    .map(([, text]) => text)
    .join('\n');

for (const [relPath, text] of ktText.entries()) {
  if (!/^package com\.hongguo\.(core|android|tv|automotive)\b/m.test(text)) {
    fail(`${relPath}: missing expected package declaration (com.hongguo.*)`);
  }
  if (/electron/i.test(text)) fail(`${relPath}: must not reference Electron`);
  if (/electronAPI/.test(text)) fail(`${relPath}: must not reference electronAPI`);
  if (/node:/.test(text)) fail(`${relPath}: must not reference node: modules`);
  if (/(?<![A-Za-z0-9])[A-Za-z]:[\\/]/.test(text)) fail(`${relPath}: contains absolute Windows drive path`);
  if (/移动云盘|GitHub项目/.test(text)) fail(`${relPath}: contains local machine path fragment`);
  if (/BEGIN [A-Z ]*PRIVATE KEY/.test(text)) fail(`${relPath}: contains private key material`);
  if (/\bsk-[A-Za-z0-9]{16,}/.test(text)) fail(`${relPath}: contains API-secret-like token`);
  if (/Bearer\s+[A-Za-z0-9._-]{12,}/.test(text)) fail(`${relPath}: contains hardcoded bearer token`);
}

// 5.1 core：纯 Kotlin/JVM，不引用 Android API
const coreKt = moduleKt('core');
if (/^import\s+(android\.|androidx\.)/m.test(coreKt)) fail('core module must not import android/androidx APIs');
for (const snippet of [
  'object EntityIds',
  'fun episodeKey(',
  'fun progressEntityId(',
  'fun resumePointerEntityId(',
  'fun libraryEntityId(',
  'fun watchEntityId(',
  '"series:$seriesId:episode:$vid"',
  '"series:$seriesId:resume"',
  '"library:$seriesId"',
  '"watch:$seriesId:$vid"',
  'object SettingsRules',
  'DEFAULT_SETTINGS',
  'SYNCABLE_KEYS',
  'DEVICE_LOCAL_KEYS',
  'fun applyPatch(',
  'fun pickSyncable(',
  '"playback.autoNext"',
  '"playback.defaultQuality"',
  '"downloads.quality"',
  '"notifications.enabled"',
  '"deviceLocal"',
  'object PlaybackRules',
  'fun pickNextEpisode(',
  'fun resumePosition(',
  'fun computeResumePosition(',
  'object SyncEnvelope',
  'fun validateChange(',
  'fun parseEntityId(',
  'fun compareOps(',
  'fun normalizeUpdatedAt(',
  'fun normalizeLocale(',
  'fun normalizeTheme(',
  'fun normalizeQuality(',
  'fun normalizeVolume(',
  'data class Series(',
  'data class Episode(',
  'data class SourceDescriptor(',
  'data class LibraryItem(',
  'data class PlaybackProgress(',
  'enum class PlaybackIntent(',
  'SAMPLE("sample")',
  'SEEK("seek")',
  'RESET("reset")',
  'EXPLICIT("explicit")',
  'resetGeneration',
  'data class DownloadTask(',
  'enum class DownloadStatus(',
  'data class UserSettings(',
  'data class DeviceInfo(',
  'data class SyncChange(',
  'baseVersion',
  'tombstone',
]) {
  if (!coreKt.includes(snippet)) fail(`core Kotlin missing expected symbol: ${snippet}`);
}
const coreTest = ktText.get('clients/android/core/src/test/kotlin/com/hongguo/core/CoreRulesTest.kt') || '';
for (const snippet of [
  '@Test',
  'entityIdsMatchJsFormat',
  'applyPatchOnlyAppliesWhitelistedValidFields',
  'applyPatchNormalizesValuesLikeJsSettings',
  'nestedPatchWinsOverFlatDottedKey',
  'pickNextEpisodeSortsByVidIndexNotByString',
  'resumePositionMatchesComputeResumePositionRules',
  'playbackIntentWireValuesMatchJs',
  'validateChangeAcceptsWellFormedEnvelope',
  'protocolVersionFormatAndSupportAreSeparateChecks',
  'parseEntityIdMatchesProtocolShapes',
  'compareOpsUsesUpdatedAtThenDeviceIdThenOpIdAscending',
  'normalizeUpdatedAtClampsInvalidAndFutureValues',
]) {
  if (!coreTest.includes(snippet)) fail(`core test missing expected case: ${snippet}`);
}

// 5.2 app：Media3 前台播放 / Compose 自适应 / 存储 / 网络
const appKt = moduleKt('app');
for (const snippet of [
  'MediaSessionService',
  'MediaSession.Builder',
  'ExoPlayer.Builder',
  'MediaController',
  'SessionToken',
  'releaseFuture(future)',
  'playbackMediaMetadata',
  'PlaybackIdentityKeys',
  'persistCurrentProgress',
  'PROGRESS_SAMPLE_INTERVAL_MS',
  'DefaultMediaNotificationProvider',
  'onGetSession',
  'onTaskRemoved',
  'enableEdgeToEdge',
  'BoxWithConstraints',
  'NavigationBar',
  'NavigationRail',
  'rememberSaveable',
  'contentDescription',
  'heightIn(min = 48.dp)',
  'PlayerView',
  'AndroidView',
  'Player.Listener',
  'DisposableEffect',
  'release()',
  'pickNextEpisode',
  'PlaybackProgress',
  'SharedPreferences',
  'JSONObject',
  'JSONArray',
  'HttpURLConnection',
  '/api/health',
  '/api/search',
  '/api/series/',
  'HONGGUO_API_BASE',
  'https://',
]) {
  if (!appKt.includes(snippet)) fail(`app Kotlin missing expected content: ${snippet}`);
}
const appPlayer = readAndroid('app/src/main/kotlin/com/hongguo/android/player/PlayerScreen.kt');
if (/ExoPlayer\.Builder\s*\(/.test(appPlayer)) fail('PlayerScreen must use PlaybackService MediaController, not create a second ExoPlayer');
if (!appKt.includes('LibraryStore.shared(context)') || !appKt.includes('libraryStore = LibraryStore.shared(this)')) {
  fail('app UI and PlaybackService must share one LibraryStore instance');
}
const appPlayerTest = readAndroid('app/src/test/kotlin/com/hongguo/android/player/PlaybackMediaItemTest.kt');
for (const snippet of [
  'mediaItemCarriesStableEpisodeIdentityAndSafeDisplayMetadata',
  'missingTitleFallsBackWithoutExposingMediaUrlAsMetadata',
  'playbackStartsAtSavedPositionClampedToKnownDuration',
  'completedEpisodeStartsAtBeginning',
  'stalePlayerItemCannotWriteProgressForNewEpisode',
  'serviceAcceptsOnlyMetadataIdentityMatchingMediaId',
]) {
  if (!appPlayerTest.includes(snippet)) fail(`app playback test missing expected case: ${snippet}`);
}
if (!/appKt.*R\.string\.playback_channel_name/s.test(appKt) && !appKt.includes('R.string.playback_channel_name')) {
  fail('app Kotlin: playback notification channel name resource should be referenced');
}
if (/Log\.[dvi]\([^)]*url/i.test(appKt)) fail('app Kotlin: must not log media/source URLs');
if (/Bearer\s/.test(appKt)) fail('app Kotlin: must not embed bearer tokens');
for (const line of appKt.split('\n')) {
  // 播放地址（stream/play url）不得写入本机持久化；coverUrl 属于资料库封面字段，不在禁止范围
  if (/prefs\.edit\(\)/.test(line) && /\b(url|stream|source|mediaitem)\b/i.test(line.replace(/coverUrl/g, ''))) {
    fail('app Kotlin: must not persist stream/source URL in SharedPreferences');
  }
}

// 5.3 tv：Compose for TV、D-pad 焦点记忆、独立布局
const tvKt = moduleKt('tv');
for (const snippet of [
  'TvLazyRow',
  'TvLazyColumn',
  'androidx.tv.foundation',
  'androidx.tv.material3',
  'FocusRequester',
  'focusRequester(',
  'onFocusChanged',
  'requestFocus()',
  'LaunchedEffect',
  'rememberSaveable',
  'focusable',
  'onKeyEvent',
  'Key.DirectionCenter',
  'ExoPlayer',
  'PlayerView',
  'pickNextEpisode',
]) {
  if (!tvKt.includes(snippet)) fail(`tv Kotlin missing expected content: ${snippet}`);
}
for (const forbidden of ['NavigationBar', 'NavigationRail', 'Scaffold']) {
  if (tvKt.includes(forbidden)) fail(`tv Kotlin must not reuse phone navigation component: ${forbidden}`);
}

// 5.4 automotive：安全门，无播放器
const autoKt = moduleKt('automotive');
for (const snippet of [
  'fun parkingAllowed(',
  'drivingState == DrivingState.PARKED && !uxRestricted',
  'DrivingStateSource',
  'enum class DrivingState',
  'PARKED',
  'fun canResumeByMediaKey(',
  'MEDIA_KEY_RESUME_WHILE_RESTRICTED',
  'CAN_RESUME_BY_MEDIA_KEY_WHILE_RESTRICTED: Boolean = false',
  'shouldPausePlayback',
  'PlaceholderDrivingStateSource',
  'TODO(policy/ux)',
]) {
  if (!autoKt.includes(snippet)) fail(`automotive Kotlin missing expected content: ${snippet}`);
}
for (const forbidden of [/exoplayer/i, /playerview/i, /mediaplayer/i, /media3/i, /androidx\.media/i]) {
  if (forbidden.test(autoKt)) fail(`automotive Kotlin must not contain player implementation (${forbidden})`);
}

// ---------- 6. Gradle / 版本目录 ----------

const settingsText = readAndroid('settings.gradle.kts');
for (const snippet of [
  'include(":core", ":app", ":tv", ":automotive")',
  'google()',
  'mavenCentral()',
  'pluginManagement',
  'dependencyResolutionManagement',
]) {
  if (!settingsText.includes(snippet)) fail(`settings.gradle.kts missing: ${snippet}`);
}

const rootBuildText = readAndroid('build.gradle.kts');
for (const snippet of [
  'alias(libs.plugins.android.application) apply false',
  'alias(libs.plugins.kotlin.android) apply false',
  'alias(libs.plugins.kotlin.jvm) apply false',
  'alias(libs.plugins.kotlin.compose) apply false',
]) {
  if (!rootBuildText.includes(snippet)) fail(`root build.gradle.kts missing: ${snippet}`);
}

const gradleProps = readAndroid('gradle.properties');
for (const key of ['android.useAndroidX=true', 'kotlin.code.style=official', 'org.gradle.jvmargs']) {
  if (!gradleProps.includes(key)) fail(`gradle.properties missing: ${key}`);
}

const wrapperProps = readAndroid('gradle/wrapper/gradle-wrapper.properties');
if (!wrapperProps.includes('gradle-8.9-bin.zip')) fail('gradle-wrapper.properties should pin Gradle 8.9');

const gitignore = readAndroid('.gitignore');
for (const pattern of ['.gradle/', 'local.properties', 'build/']) {
  if (!gitignore.includes(pattern)) fail(`.gitignore missing pattern: ${pattern}`);
}

// 解析 libs.versions.toml
const tomlText = readAndroid('gradle/libs.versions.toml');
const catalog = { versions: new Set(), libraries: new Set(), plugins: new Set() };
let tomlSection = '';
for (const rawLine of tomlText.split('\n')) {
  const line = rawLine.trim();
  if (!line || line.startsWith('#')) continue;
  const sectionMatch = line.match(/^\[([a-z]+)\]$/);
  if (sectionMatch) {
    tomlSection = sectionMatch[1];
    continue;
  }
  const entryMatch = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
  if (!entryMatch) continue;
  const [, key, value] = entryMatch;
  if (tomlSection === 'versions') catalog.versions.add(key);
  else if (tomlSection === 'libraries' || tomlSection === 'plugins') {
    catalog[tomlSection].add(key);
    const refMatch = value.match(/version\.ref\s*=\s*"([^"]+)"/);
    if (refMatch && !catalog.versions.has(refMatch[1])) {
      fail(`libs.versions.toml: ${key} references unknown version "${refMatch[1]}"`);
    }
  }
}
if (catalog.libraries.size === 0) fail('libs.versions.toml: no [libraries] entries parsed');
for (const required of [
  'androidx-compose-bom',
  'androidx-media3-exoplayer',
  'androidx-media3-ui',
  'androidx-media3-session',
  'androidx-tv-foundation',
  'androidx-tv-material',
  'androidx-activity-compose',
  'androidx-lifecycle-runtime-ktx',
  'androidx-compose-material3',
  'junit',
]) {
  if (!catalog.libraries.has(required)) fail(`libs.versions.toml: missing library alias "${required}"`);
}
for (const required of ['android-application', 'kotlin-android', 'kotlin-jvm', 'kotlin-compose']) {
  if (!catalog.plugins.has(required)) fail(`libs.versions.toml: missing plugin alias "${required}"`);
}

// 所有 gradle.kts 中的 libs.* 引用都必须在版本目录中存在
const gradleFiles = allFiles.filter((full) => full.endsWith('.gradle.kts'));
for (const full of gradleFiles) {
  const text = fs.readFileSync(full, 'utf8');
  for (const match of text.matchAll(/\blibs\.plugins\.([A-Za-z0-9_.]+)/g)) {
    const alias = match[1].replace(/\./g, '-');
    if (!catalog.plugins.has(alias)) fail(`${rel(full)}: unknown plugin alias libs.plugins.${match[1]} (expected "${alias}")`);
  }
  for (const match of text.matchAll(/\blibs\.(?!plugins\.)([A-Za-z0-9_.]+)/g)) {
    if (match[0].endsWith('.toml')) continue; // 注释中的文件路径 gradle/libs.versions.toml，不是版本目录访问器
    const alias = match[1].replace(/\./g, '-');
    if (!catalog.libraries.has(alias)) fail(`${rel(full)}: unknown library alias libs.${match[1]} (expected "${alias}")`);
  }
}

// 各模块 build.gradle.kts 关键约束
const coreBuild = readAndroid('core/build.gradle.kts');
for (const snippet of ['`java-library`', 'alias(libs.plugins.kotlin.jvm)', 'libs.junit']) {
  if (!coreBuild.includes(snippet)) fail(`core/build.gradle.kts missing: ${snippet}`);
}

const appBuild = readAndroid('app/build.gradle.kts');
for (const snippet of [
  'namespace = "com.hongguo.android"',
  'buildConfigField("String", "HONGGUO_API_BASE"',
  'compose = true',
  'buildConfig = true',
  'implementation(project(":core"))',
  'libs.androidx.media3.exoplayer',
  'libs.androidx.media3.ui',
  'libs.androidx.media3.session',
  'libs.androidx.compose.material3',
]) {
  if (!appBuild.includes(snippet)) fail(`app/build.gradle.kts missing: ${snippet}`);
}
if (!appBuild.includes('compileSdk = 35')) fail('app/build.gradle.kts should target compileSdk 35');

const tvBuild = readAndroid('tv/build.gradle.kts');
for (const snippet of [
  'namespace = "com.hongguo.tv"',
  'implementation(project(":core"))',
  'libs.androidx.tv.foundation',
  'libs.androidx.tv.material',
  'libs.androidx.media3.exoplayer',
  'libs.androidx.media3.ui',
  'buildConfigField("String", "HONGGUO_API_BASE"',
]) {
  if (!tvBuild.includes(snippet)) fail(`tv/build.gradle.kts missing: ${snippet}`);
}
const tvBuildNoComments = tvBuild.replace(/\/\/[^\n]*/g, '');
if (tvBuildNoComments.includes('libs.androidx.compose.material3')) fail('tv/build.gradle.kts must not depend on phone material3');

const autoBuild = readAndroid('automotive/build.gradle.kts');
const autoBuildNoComments = autoBuild.replace(/\/\/[^\n]*/g, '');
for (const snippet of ['namespace = "com.hongguo.automotive"', 'implementation(project(":core"))', 'minSdk = 29']) {
  if (!autoBuildNoComments.includes(snippet)) fail(`automotive/build.gradle.kts missing: ${snippet}`);
}
if (/media3|exoplayer/i.test(autoBuildNoComments)) fail('automotive/build.gradle.kts must not depend on Media3/ExoPlayer (no player before policy review)');

// ---------- 7. README 如实声明 ----------

const readme = readAndroid('README.md');
for (const snippet of ['未编译', '未安装', '未实机', '未运行', '320×180', '政策', 'check-native-android.cjs', 'Media3', 'FocusRequester', 'HongGuo Sync']) {
  if (!readme.includes(snippet)) fail(`README.md missing expected disclosure: ${snippet}`);
}

// ---------- 输出 ----------

const summary = `files=${allFiles.length} xml=${xmlFiles.length} kt=${ktFiles.length}`;
if (errors.length > 0) {
  for (const message of errors) console.error(`FAIL: ${message}`);
  console.error(`[check-native-android] ${summary} -> ${errors.length} problem(s); static scaffold check failed`);
  process.exit(1);
}
console.log(`[check-native-android] ${summary}`);
console.log('[check-native-android] PASS - Android family scaffold structure OK (only static scaffold check, not compilation/build/device verification)');
