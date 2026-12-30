#!/usr/bin/env node
'use strict';

// 真实 Android 工具链构建与 APK 核验脚本（非静态断言）。
//
// 工具链就绪时：调用 Gradle 执行 :core:test、:app:testDebugUnitTest 与三个 assembleDebug，解析 JUnit XML 结果，
// 先将源码复制到 .local/analysis/android-build/validation-project-*/android（跳过 .gradle/build，兼容同步盘 Cloud Files），
// 再用 aapt2 核验 APK 的包名、版本、SDK、权限与组件，并将 APK 复制到
// .local/analysis/android-build/apks/（该目录被 .gitignore 忽略）。
// 工具链缺失时：输出明确的「未安装工具链」跳过提示，不伪装 PASS；
// 需要 CI 强制失败时传入 --strict。仅检查工具链而不构建可传入 --check-toolchain。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const ANDROID_DIR = path.join(ROOT, 'clients', 'android');
const TOOLCHAINS = path.join(ROOT, '.local', 'toolchains');
const ANALYSIS = path.join(ROOT, '.local', 'analysis', 'android-build');
const APK_DIR = path.join(ANALYSIS, 'apks');
const GENERATED_ANDROID_DIRS = new Set(['.gradle', 'build']);
const STRICT = process.argv.includes('--strict');
const CHECK_ONLY = process.argv.includes('--check-toolchain');

const ANDROID_PLATFORM = 'android-35';
const BUILD_TOOLS = '35.0.0';
const EXPECTED_JAVA_MAJOR = 21;
const EXPECTED_GRADLE_MAJOR = 8;
const EXPECTED_GRADLE_MINOR = 9;
const MIN_JUNIT_TESTS = 21;
const MIN_APP_JUNIT_TESTS = 6;

const APK_SPECS = [
  {
    task: ':app:assembleDebug',
    module: 'app',
    apk: 'app-debug.apk',
    packageName: 'com.hongguo.android',
    versionCode: '1',
    versionName: '0.1.0-scaffold',
    minSdk: '26',
    targetSdk: '35',
    usesPermissions: [
      'android.permission.INTERNET',
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
      'android.permission.WAKE_LOCK',
    ],
    launchableActivity: 'com.hongguo.android.MainActivity',
    categories: ['android.intent.category.LAUNCHER'],
    components: [
      'activity com.hongguo.android.MainActivity',
      'service com.hongguo.android.playback.PlaybackService',
    ],
  },
  {
    task: ':tv:assembleDebug',
    module: 'tv',
    apk: 'tv-debug.apk',
    packageName: 'com.hongguo.tv',
    versionCode: '1',
    versionName: '0.1.0-scaffold',
    minSdk: '26',
    targetSdk: '35',
    usesPermissions: ['android.permission.INTERNET'],
    // aapt2 badging 只报告 LAUNCHER，不报告 LEANBACK_LAUNCHER；TV 入口在 xmltree 中核验。
    launchableActivity: null,
    categories: ['android.intent.category.LEANBACK_LAUNCHER'],
    components: ['activity com.hongguo.tv.MainActivity'],
  },
  {
    task: ':automotive:assembleDebug',
    module: 'automotive',
    apk: 'automotive-debug.apk',
    packageName: 'com.hongguo.automotive',
    versionCode: '1',
    versionName: '0.1.0-scaffold',
    minSdk: '29',
    targetSdk: '35',
    usesPermissions: [],
    launchableActivity: null,
    categories: [],
    components: ['activity com.hongguo.automotive.MainActivity'],
  },
];

const argValue = (prefix) => {
  const exact = process.argv.find((a) => a === prefix);
  if (exact) return process.argv[process.argv.indexOf(exact) + 1];
  const inline = process.argv.find((a) => a.startsWith(`${prefix}=`));
  return inline ? inline.slice(prefix.length + 1) : null;
};

function existsFile(p) {
  return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isFile();
}

function existsDir(p) {
  return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isDirectory();
}

function findJavaHome() {
  const candidates = [
    argValue('--java-home'),
    process.env.JAVA_HOME,
    'C:/Users/18155/AppData/Local/AndroidAnalysis/jdk/jdk-21.0.13.1+2',
  ].filter(Boolean);
  for (const candidate of candidates) {
    const exe = path.join(candidate, 'bin', 'java.exe');
    const unixExe = path.join(candidate, 'bin', 'java');
    if (existsFile(exe) || existsFile(unixExe)) return candidate;
  }
  return null;
}

function findGradle() {
  const local = path.join(TOOLCHAINS, 'gradle-8.9', 'bin', 'gradle.bat');
  if (existsFile(local)) return local;
  const localUnix = path.join(TOOLCHAINS, 'gradle-8.9', 'bin', 'gradle');
  if (existsFile(localUnix)) return localUnix;
  return argValue('--gradle');
}

function findSdk() {
  const candidates = [
    argValue('--sdk'),
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    path.join(TOOLCHAINS, 'android-sdk'),
  ].filter(Boolean);
  return candidates.find(existsDir) || null;
}

function minimalEnv(extra = {}) {
  const env = {
    PATH: process.env.PATH || 'C:\\Windows\\System32;C:\\Windows',
    SystemRoot: process.env.SystemRoot || 'C:\\Windows',
    TEMP: process.env.TEMP || os.tmpdir(),
    TMP: process.env.TMP || os.tmpdir(),
  };
  if (process.env.USERPROFILE) env.USERPROFILE = process.env.USERPROFILE;
  if (process.env.LOCALAPPDATA) env.LOCALAPPDATA = process.env.LOCALAPPDATA;
  if (process.env.APPDATA) env.APPDATA = process.env.APPDATA;
  return { ...env, ...extra };
}

function detectToolchain() {
  const missing = [];
  const javaHome = findJavaHome();
  if (!javaHome) missing.push('JDK 21（--java-home 或 JAVA_HOME）');
  const gradle = findGradle();
  if (!gradle) missing.push('Gradle 8.9（.local/toolchains/gradle-8.9 或 --gradle）');
  const sdk = findSdk();
  if (!sdk) missing.push('Android SDK（.local/toolchains/android-sdk 或 ANDROID_HOME）');
  const aapt2 = sdk ? path.join(sdk, 'build-tools', BUILD_TOOLS, 'aapt2.exe') : null;
  const androidJar = sdk ? path.join(sdk, 'platforms', ANDROID_PLATFORM, 'android.jar') : null;
  const adb = sdk ? path.join(sdk, 'platform-tools', 'adb.exe') : null;
  if (sdk && !existsFile(androidJar)) missing.push(`Android SDK platform ${ANDROID_PLATFORM}（android.jar）`);
  if (sdk && !existsFile(aapt2)) missing.push(`Android SDK build-tools ${BUILD_TOOLS}（aapt2.exe）`);
  if (sdk && !existsFile(adb)) missing.push('Android SDK platform-tools（adb.exe）');
  const gradleUserHome = argValue('--gradle-home') || path.join(TOOLCHAINS, 'gradle-home');
  return {
    ready: missing.length === 0,
    missing,
    javaHome,
    gradle,
    sdk,
    aapt2,
    gradleUserHome,
  };
}

function runGradle(gradle, args, env, cwd, capture = false) {
  // Windows 下 .bat 需要 shell:true；Node 已默认禁用不经 shell 启动 .bat/.cmd。
  const useShell = process.platform === 'win32' && /\.(bat|cmd)$/i.test(gradle);
  const cmd = useShell && /\s/.test(gradle) ? `"${gradle}"` : gradle;
  return spawnSync(cmd, args, {
    cwd,
    env,
    windowsHide: true,
    shell: useShell,
    ...(capture ? { encoding: 'utf8' } : { stdio: 'inherit' }),
  });
}

function parseVersion(output, label, major, minor) {
  const match = label === 'Java'
    ? output.match(/(?:java version|openjdk version)\s+"(\d+)(?:\.(\d+))?/)
    : output.match(new RegExp(`${label}\\s+(\\d+)(?:\\.(\\d+))?`));
  if (!match) return `${label} 版本无法解析`;
  const gotMajor = Number(match[1]);
  const gotMinor = Number(match[2] || 0);
  if (label === 'Java') {
    const ok = gotMajor >= EXPECTED_JAVA_MAJOR;
    return `Java ${gotMajor} (${ok ? 'OK' : `需要 >= ${EXPECTED_JAVA_MAJOR}`})`;
  }
  const ok = gotMajor === major && gotMinor >= minor;
  return `Gradle ${gotMajor}.${gotMinor} (${ok ? 'OK' : `需要 ${major}.${minor}+`})`;
}

function readJunitResults(module) {
  const taskDirectory = module === 'core' ? 'test' : 'testDebugUnitTest';
  const dir = path.join(VALIDATION_ANDROID_DIR, module, 'build', 'test-results', taskDirectory);
  if (!existsDir(dir)) return { files: [], tests: 0, failures: 0, errors: 0, skipped: 0 };
  const files = fs.readdirSync(dir).filter((f) => f.startsWith('TEST-') && f.endsWith('.xml'));
  const total = { files, tests: 0, failures: 0, errors: 0, skipped: 0 };
  for (const file of files) {
    const xml = fs.readFileSync(path.join(dir, file), 'utf8');
    const suite = xml.match(/<testsuite\b[^>]*>/);
    if (!suite) continue;
    for (const key of ['tests', 'failures', 'errors', 'skipped']) {
      const attr = suite[0].match(new RegExp(`\\b${key}="(\\d+)"`));
      if (attr) total[key] += Number(attr[1]);
    }
  }
  return total;
}

function parseBadging(text) {
  const single = (key) => {
    const match = text.match(new RegExp(`^${key}: (?:name='([^']*)'|versionCode='([^']*)'|versionName='([^']*)'|'([^']*)')`, 'm'));
    return match ? (match[1] || match[2] || match[3] || match[4]) : null;
  };
  const pkg = text.match(/^package: (.+)$/m);
  const attrs = {};
  if (pkg) {
    for (const m of pkg[1].matchAll(/(\w+)='([^']*)'/g)) attrs[m[1]] = m[2];
  }
  const permissions = [...text.matchAll(/^uses-permission: name='([^']+)'/gm)].map((m) => m[1]);
  const features = [...text.matchAll(/^uses-feature(?:-not-required)?: name='([^']+)'/gm)].map((m) => m[1]);
  const launchable = text.match(/^launchable-activity: name='([^']+)'/m);
  const sdkVersion = text.match(/^minSdkVersion:'([^']+)'/m);
  const targetSdkVersion = text.match(/^targetSdkVersion:'([^']+)'/m);
  return {
    packageName: attrs.name || null,
    versionCode: attrs.versionCode || null,
    versionName: attrs.versionName || null,
    compileSdkVersion: attrs.compileSdkVersion || null,
    sdkVersion: sdkVersion ? sdkVersion[1] : null,
    targetSdkVersion: targetSdkVersion ? targetSdkVersion[1] : null,
    permissions,
    features,
    launchableActivity: launchable ? launchable[1] : null,
  };
}

function parseXmlManifest(text) {
  const components = [];
  const categories = [];
  for (const match of text.matchAll(/E: (activity|service|receiver|provider) \([^)]*\)/g)) {
    const tail = text.slice(match.index, match.index + 600);
    const name = tail.match(/A: (?:http:\/\/schemas\.android\.com\/apk\/res\/android:)?name\(0x01010003\)="([^"]+)"/);
    if (name) components.push(`${match[1]} ${name[1]}`);
  }
  for (const match of text.matchAll(/A: (?:http:\/\/schemas\.android\.com\/apk\/res\/android:)?name\(0x01010003\)="(android\.intent\.category\.[\w.]+)"/g)) {
    if (!categories.includes(match[1])) categories.push(match[1]);
  }
  return { components, categories };
}

function activityExported(text, activityName) {
  for (const match of text.matchAll(/E: activity \([^)]*\)/g)) {
    const tail = text.slice(match.index, match.index + 900);
    const name = tail.match(/A: (?:http:\/\/schemas\.android\.com\/apk\/res\/android:)?name\(0x01010003\)="([^"]+)"/);
    if (!name || name[1] !== activityName) continue;
    const exported = tail.match(/exported\(0x01010010\)=(true|false)/);
    return exported ? exported[1] : null;
  }
  return null;
}

function verifyApk(aapt2, apkPath, spec) {
  const badging = spawnSync(aapt2, ['dump', 'badging', apkPath], { encoding: 'utf8', windowsHide: true });
  if (badging.status !== 0) throw new Error(`aapt2 dump badging failed for ${apkPath}: ${badging.stderr || badging.stdout}`);
  const info = parseBadging(badging.stdout);
  const xmltree = spawnSync(aapt2, ['dump', 'xmltree', apkPath, '--file', 'AndroidManifest.xml'], { encoding: 'utf8', windowsHide: true });
  if (xmltree.status !== 0) throw new Error(`aapt2 dump xmltree failed for ${apkPath}: ${xmltree.stderr || xmltree.stdout}`);
  const manifest = parseXmlManifest(xmltree.stdout);
  const errors = [];
  const expect = (label, actual, expected) => {
    if (actual !== expected) errors.push(`${label}: expected ${expected}, got ${actual}`);
  };
  expect('package', info.packageName, spec.packageName);
  expect('versionCode', info.versionCode, spec.versionCode);
  expect('versionName', info.versionName, spec.versionName);
  expect('compileSdkVersion', info.compileSdkVersion, '35');
  expect('minSdkVersion', info.sdkVersion, spec.minSdk);
  expect('targetSdkVersion', info.targetSdkVersion, spec.targetSdk);
  expect('launchable-activity', info.launchableActivity, spec.launchableActivity);
  expect('activity exported', activityExported(xmltree.stdout, `${spec.packageName}.MainActivity`), spec.categories.length ? 'true' : 'false');
  for (const category of spec.categories) {
    if (!manifest.categories.includes(category)) errors.push(`missing intent category: ${category}`);
  }
  for (const permission of spec.usesPermissions) {
    if (!info.permissions.includes(permission)) errors.push(`missing permission: ${permission}`);
  }
  for (const component of spec.components) {
    if (!manifest.components.includes(component)) errors.push(`missing component: ${component}`);
  }
  return {
    file: path.relative(ROOT, apkPath).split(path.sep).join('/'),
    sizeBytes: fs.statSync(apkPath).size,
    ...info,
    categories: manifest.categories,
    components: manifest.components,
    errors,
  };
}

const toolchain = detectToolchain();
if (!toolchain.ready) {
  console.log('[SKIP] 未安装 Android 工具链：本次未执行 Gradle 测试与 APK 打包，结果不是 PASS。');
  for (const item of toolchain.missing) console.log(`  - 缺失：${item}`);
  console.log('  - 就绪工具链示例：.local/toolchains/{gradle-8.9,android-sdk,gradle-home} + JDK 21');
  console.log('  - 若需强制失败（例如 CI 构建任务），请附加 --strict；仅检查工具链请附加 --check-toolchain。');
  process.exit(STRICT ? 1 : 0);
}

const gradleEnv = minimalEnv({
  JAVA_HOME: toolchain.javaHome,
  ANDROID_HOME: toolchain.sdk,
  ANDROID_SDK_ROOT: toolchain.sdk,
  GRADLE_USER_HOME: toolchain.gradleUserHome,
});

const javaVersion = spawnSync(path.join(toolchain.javaHome, 'bin', 'java.exe'), ['-version'], { encoding: 'utf8', env: gradleEnv, windowsHide: true });
console.log(`[check-android-build] ${parseVersion(javaVersion.stderr || javaVersion.stdout, 'Java')}`);
const gradleVersion = runGradle(toolchain.gradle, ['--version'], gradleEnv, ANDROID_DIR, true);
console.log(`[check-android-build] ${parseVersion(gradleVersion.stdout || gradleVersion.stderr || '', 'Gradle', EXPECTED_GRADLE_MAJOR, EXPECTED_GRADLE_MINOR)}`);
console.log(`[check-android-build] SDK: ${toolchain.sdk}`);
if (CHECK_ONLY) {
  console.log('[check-android-build] 工具链就绪（--check-toolchain，未执行构建）。');
  process.exit(0);
}

const validationRoot = fs.mkdtempSync(path.join(ANALYSIS, 'validation-project-'));
const VALIDATION_ANDROID_DIR = path.join(validationRoot, 'android');
fs.mkdirSync(VALIDATION_ANDROID_DIR, { recursive: true });
fs.cpSync(ANDROID_DIR, VALIDATION_ANDROID_DIR, {
  recursive: true,
  dereference: true,
  force: false,
  filter: (sourcePath) => {
    const relative = path.relative(ANDROID_DIR, sourcePath);
    return !relative || !relative.split(path.sep).some((part) => GENERATED_ANDROID_DIRS.has(part));
  },
});
console.log(`[check-android-build] Gradle source copy: ${path.relative(ROOT, VALIDATION_ANDROID_DIR).split(path.sep).join('/')}`);

const tasks = [':core:test', ':app:testDebugUnitTest', ...APK_SPECS.map((s) => s.task)];
const gradleResult = runGradle(
  toolchain.gradle,
  ['--no-daemon', '--no-build-cache', ...tasks, '--console=plain'],
  gradleEnv,
  VALIDATION_ANDROID_DIR
);
if (gradleResult.status !== 0) {
  console.error(`[check-android-build] FAIL: Gradle 构建失败（exit=${gradleResult.status}）`);
  process.exit(gradleResult.status || 1);
}

const coreJunit = readJunitResults('core');
const appJunit = readJunitResults('app');
console.log(`[check-android-build] :core JUnit: ${coreJunit.tests} tests, ${coreJunit.failures} failures, ${coreJunit.errors} errors, ${coreJunit.skipped} skipped (${coreJunit.files.length} XML)`);
console.log(`[check-android-build] :app JUnit: ${appJunit.tests} tests, ${appJunit.failures} failures, ${appJunit.errors} errors, ${appJunit.skipped} skipped (${appJunit.files.length} XML)`);
if (coreJunit.tests < MIN_JUNIT_TESTS || coreJunit.failures || coreJunit.errors || coreJunit.skipped || appJunit.tests < MIN_APP_JUNIT_TESTS || appJunit.failures || appJunit.errors || appJunit.skipped) {
  console.error('[check-android-build] FAIL: JUnit 结果不满足要求');
  process.exit(1);
}

fs.mkdirSync(APK_DIR, { recursive: true });
const apkResults = [];
for (const spec of APK_SPECS) {
  const built = path.join(VALIDATION_ANDROID_DIR, spec.module, 'build', 'outputs', 'apk', 'debug', spec.apk);
  if (!existsFile(built)) throw new Error(`missing built APK: ${built}`);
  const dest = path.join(APK_DIR, spec.apk);
  fs.copyFileSync(built, dest);
  const result = verifyApk(toolchain.aapt2, dest, spec);
  apkResults.push(result);
  if (result.errors.length) {
    console.error(`[check-android-build] FAIL ${spec.apk}: ${result.errors.join('; ')}`);
  }
  console.log(`[check-android-build] APK ${spec.apk}: ${result.sizeBytes} bytes, package=${result.packageName}, version=${result.versionName}(${result.versionCode}), minSdk=${result.sdkVersion}, targetSdk=${result.targetSdkVersion}, permissions=${result.permissions.length}, components=${result.components.join(', ')}`);
}
if (apkResults.some((r) => r.errors.length)) process.exit(1);

console.log(JSON.stringify({
  passed: true,
  junit: { core: coreJunit, app: appJunit },
  apks: apkResults.map(({ file, sizeBytes, packageName, versionCode, versionName, sdkVersion, targetSdkVersion, permissions, components }) => ({
    file, sizeBytes, packageName, versionCode, versionName, sdkVersion, targetSdkVersion, permissions, components,
  })),
  deviceRun: false,
  upstreamPlayback: false,
  releaseSigned: false,
}, null, 2));
