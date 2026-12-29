// 静态检查 Linux/macOS 桌面构建配置与平台产物工作流。
// 不联网、不启动 GUI、不执行 electron-builder 或 Docker；只读取仓库文件。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const root = path.resolve(__dirname, '..');
const readText = file => fs.readFileSync(path.join(root, file), 'utf8');
const exists = file => fs.existsSync(path.join(root, file));
const readJson = file => JSON.parse(readText(file));
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const pkg = readJson('package.json');
const publicVersion = pkg.version.replace(/^(\d+\.\d+)\.0$/, '$1');
const workflowFile = '.github/workflows/platform-artifacts.yml';

const workflow = () => {
  const raw = readText(workflowFile);
  const doc = yaml.load(raw);
  return { raw, doc, on: doc.on ?? doc[true], jobs: doc.jobs || {} };
};
const has = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);
const stepsOf = job => (job && Array.isArray(job.steps) ? job.steps : []);
const stepText = step => [step.name, step.if, step.run, step.uses, JSON.stringify(step.with ?? {}), JSON.stringify(step.env ?? {})]
  .filter(Boolean).join('\n');
const jobText = job => stepsOf(job).map(stepText).join('\n');
const findStep = (job, predicate) => stepsOf(job).find(predicate);

let passed = 0;
const failures = [];
function check(name, run) {
  try {
    run();
    passed++;
    console.log('PASS ' + name);
  } catch (error) {
    failures.push(name);
    console.error('FAIL ' + name + ': ' + error.message);
  }
}

check('Linux build scripts invoke electron-builder for the Linux x64 target without publishing', () => {
  for (const name of ['build:linux', 'build:linux:dir']) {
    const script = pkg.scripts && pkg.scripts[name];
    assert.equal(typeof script, 'string', `missing scripts.${name}`);
    assert.match(script, /npm run build:react/, `${name} must build the renderer first`);
    assert.match(script, /electron-builder --linux --x64/, `${name} must target Linux x64`);
    assert.match(script, /--publish never/, `${name} must never publish`);
  }
  assert.match(pkg.scripts['build:linux:dir'], /--dir\b/, 'build:linux:dir must emit an unpacked directory build');
});

check('Linux target builds AppImage and deb for x64 with an existing PNG icon', () => {
  const linux = pkg.build && pkg.build.linux;
  assert.ok(linux, 'build.linux is missing');
  const targets = Array.isArray(linux.target) ? linux.target : [];
  for (const name of ['AppImage', 'deb']) {
    const target = targets.find(item => item && item.target === name);
    assert.ok(target, `build.linux.target must include ${name}`);
    assert.ok(Array.isArray(target.arch) && target.arch.includes('x64'), `${name} must target x64`);
  }
  assert.equal(linux.category, 'AudioVideo');
  assert.equal(linux.executableName, 'hongguo');
  assert.equal(linux.icon, 'build/icon.png');
  assert.ok(exists(linux.icon), `Linux icon is missing: ${linux.icon}`);
  const icon = fs.readFileSync(path.join(root, linux.icon));
  assert.equal(icon.subarray(1, 4).toString('ascii'), 'PNG', 'Linux icon must be a PNG');
  assert.ok(icon.readUInt32BE(16) >= 256 && icon.readUInt32BE(20) >= 256, 'Linux icon must be at least 256x256');
});

check('Linux artifact name and desktop entry use the public two-part release version', () => {
  const linux = pkg.build.linux;
  const pattern = new RegExp(`-${escapeRegExp(publicVersion)}-linux-\\$\\{arch\\}\\.\\$\\{ext\\}$`);
  assert.match(linux.artifactName || '', pattern, `linux.artifactName must end with -${publicVersion}-linux-\${arch}.\${ext}`);
  assert.ok(!linux.artifactName.includes('${version}'), 'linux.artifactName must not leak the raw internal version');
  assert.match(linux.maintainer || '', /^[^<>]+ <[^<>\s]+@[^<>\s]+>$/, 'deb maintainer must look like "Name <email>"');
  const entry = (linux.desktop && linux.desktop.entry) || {};
  for (const key of ['Name', 'Comment', 'Categories']) {
    assert.ok(typeof entry[key] === 'string' && entry[key].trim(), `linux.desktop.entry.${key} is required`);
  }
  assert.ok(entry.Categories.endsWith(';'), 'desktop Categories must be a semicolon-terminated list');
});

check('Linux resources do not reference missing files or unbundled FFmpeg', () => {
  const linux = pkg.build.linux;
  const resources = [];
  for (const key of ['extraResources', 'extraFiles']) {
    if (Array.isArray(linux[key])) resources.push(...linux[key].filter(Boolean));
  }
  for (const resource of resources) {
    const from = typeof resource === 'string' ? resource : resource.from;
    assert.ok(from, 'Linux resource entries need a "from" path');
    assert.ok(exists(from), `Linux resource source does not exist: ${from}`);
  }
  assert.ok(!resources.some(resource => /ffmpeg/i.test(String(resource.from || ''))),
    'Linux FFmpeg resources must not be declared before licensed binaries exist in the repository');
});

check('Existing Windows and macOS packaging configuration is preserved', () => {
  const build = pkg.build;
  assert.equal(pkg.main, 'src/native/app-entry.cjs');
  assert.equal(pkg.license, 'GPL-3.0');
  assert.ok(build.artifactName.includes(`-${publicVersion}-`) && build.artifactName.includes('${os}') && build.artifactName.includes('${arch}'));
  assert.ok(!build.artifactName.includes('${version}'));
  for (const file of ['main.js', 'preload.js', 'dist-react/**/*', 'src/native/**/*', 'src/store.js', 'build/icon.ico']) {
    assert.ok(build.files.includes(file), `build.files must keep ${file}`);
  }

  const winTargets = Array.isArray(build.win.target) ? build.win.target : [];
  assert.ok(winTargets.some(target => target.target === 'nsis' && Array.isArray(target.arch) && target.arch.includes('x64')), 'win target must stay nsis x64');
  assert.equal(build.win.icon, 'build/icon.ico');
  assert.ok(exists(build.win.icon), 'Windows icon is missing');
  assert.equal(build.win.requestedExecutionLevel, 'asInvoker');
  assert.ok(build.win.extraResources.some(resource => resource.from === 'build/ffmpeg' && resource.filter.includes('ffmpeg.exe')), 'Windows bundled FFmpeg resource must stay');
  assert.ok(build.win.extraFiles.some(file => file.from === 'build/ffmpeg/FFmpeg-Corresponding-Source.tar.gz' && file.to === 'FFmpeg-Corresponding-Source.tar.gz'), 'Windows corresponding-source archive must stay');

  assert.ok(build.portable.artifactName.includes(`-${publicVersion}-`), 'portable artifactName must keep the public version');
  assert.equal(build.nsis.include, 'build/account-uninstall.nsh');
  assert.ok(exists(build.nsis.include), 'nsis include script is missing');
  assert.equal(build.nsis.oneClick, false);
  assert.equal(build.nsis.artifactName, `hongguo-downloader-${publicVersion}-win-x64-setup.\${ext}`);

  const macTargets = Array.isArray(build.mac.target) ? build.mac.target : [];
  for (const name of ['dmg', 'zip']) {
    const target = macTargets.find(item => item.target === name);
    assert.ok(target && target.arch.includes('arm64') && target.arch.includes('x64'), `mac ${name} target must keep arm64 and x64`);
  }
  assert.equal(build.mac.category, 'public.app-category.video');
  assert.equal(build.mac.icon, 'build/icon.png');
  assert.equal(build.mac.identity, '-');
  assert.equal(build.mac.hardenedRuntime, false);
  assert.equal(build.mac.notarize, false);
  assert.equal(build.mac.minimumSystemVersion, '13.0');
  assert.ok(build.mac.extraResources.some(resource => resource.from === 'build/app-update.yml' && resource.to === 'app-update.yml'), 'mac updater configuration must stay');
  assert.ok(build.mac.extraResources.some(resource => resource.from === 'build/ffmpeg/darwin-${arch}' && resource.filter.includes('ffmpeg')), 'mac bundled FFmpeg resource must stay');
  for (const binary of ['Contents/Resources/bin/ffmpeg', 'Contents/Resources/bin/ffprobe']) {
    assert.ok(build.mac.binaries.includes(binary), `mac binaries must keep ${binary}`);
  }

  assert.deepEqual(build.publish, { provider: 'github', owner: 'yuchen0x1', repo: 'HongGuo-PC' });
});

check('Platform artifacts workflow is read-only and correctly triggered', () => {
  assert.ok(exists(workflowFile), `${workflowFile} is missing`);
  const { doc, on, jobs, raw } = workflow();
  assert.ok(typeof doc.name === 'string' && doc.name.trim(), 'workflow name is required');
  assert.deepEqual(doc.permissions, { contents: 'read' });
  assert.ok(has(on, 'push') && has(on, 'pull_request') && has(on, 'workflow_dispatch'), 'workflow must trigger on push, pull_request and workflow_dispatch');
  const push = on.push || {};
  assert.deepEqual(push.branches, ['main'], 'push must be limited to main so pull requests are not built twice');
  assert.deepEqual(doc.concurrency, { group: 'platform-artifacts-${{ github.ref }}', 'cancel-in-progress': true });
  for (const jobName of ['web-and-docker', 'linux-desktop', 'macos-desktop']) {
    assert.ok(jobs[jobName], `missing job ${jobName}`);
  }
  for (const [jobName, job] of Object.entries(jobs)) {
    if (job.permissions === undefined) continue;
    assert.ok(Object.values(job.permissions).every(value => value === 'read'), `${jobName} must not claim write permissions`);
  }
  assert.ok(!/\bcontents:\s*write\b|\bwrite-all\b/.test(raw), 'workflow text must not request write permissions');
});

check('Platform artifacts actions are pinned to existing workflow SHAs and uploads stay archived', () => {
  const { raw, jobs } = workflow();
  const workflowDir = path.join(root, '.github', 'workflows');
  const existingPins = new Set();
  for (const name of fs.readdirSync(workflowDir).filter(item => /\.ya?ml$/.test(item) && item !== 'platform-artifacts.yml')) {
    const text = fs.readFileSync(path.join(workflowDir, name), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*-?\s*uses:\s*([^\s#]+)/);
      if (match) existingPins.add(match[1]);
    }
  }
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^\s*-?\s*uses:\s*([^\s#]+)/);
    if (!match) continue;
    const [action, ref] = match[1].split('@');
    assert.ok(!action.startsWith('./'), `use a pinned shared action instead of ${action}`);
    assert.ok(ref && /^[0-9a-f]{40}$/.test(ref), `${action}@${ref} must be pinned to a 40-character commit SHA`);
    assert.ok(existingPins.has(match[1]), `${match[1]} must reuse a pinned version already present in another workflow`);
  }
  for (const [jobName, job] of Object.entries(jobs)) {
    for (const step of stepsOf(job)) {
      if (step.uses && step.uses.startsWith('actions/upload-artifact@')) {
        assert.equal(step.with && step.with.archive, true, `${jobName} upload-artifact must keep archive: true`);
      }
      if (step.uses && step.uses.startsWith('actions/checkout@')) {
        assert.equal(step.with && step.with['persist-credentials'], false, `${jobName} checkout must not persist credentials`);
      }
    }
  }
});

check('web-and-docker job builds the browser client and probes container health', () => {
  const job = workflow().jobs['web-and-docker'];
  assert.match(String(job['runs-on']), /^ubuntu/, 'web-and-docker must run on Ubuntu');
  assert.equal(job['timeout-minutes'], 25);
  const text = jobText(job);
  for (const needle of [
    'npm ci',
    'npm run build:web',
    'dist-web/index.html',
    'docker build -t hongguo-server:ci .',
    'docker run -d --name hongguo-ci -p 8787:8787',
    'HONGGUO_SETUP_KEY=ci-setup-key',
    'http://127.0.0.1:8787/api/health',
    'seq 1 30',
    'docker logs hongguo-ci',
    'docker rm -f hongguo-ci',
  ]) {
    assert.ok(text.includes(needle), `web-and-docker must contain: ${needle}`);
  }
  assert.match(text, /"ok"\[\[:space:\]\]\*:\[\[:space:\]\]\*true/, 'health check must assert "ok":true');
  assert.match(text, /"status"\[\[:space:\]\]\*:\[\[:space:\]\]\*"ok"/, 'health check must assert "status":"ok"');
  const logStep = findStep(job, step => String(step.run || '').includes('docker logs hongguo-ci'));
  assert.ok(logStep, 'a step must print docker logs');
  assert.equal(logStep.if, 'always()', 'container logs must be printed even when the health check fails');
  const removeStep = findStep(job, step => String(step.run || '').includes('docker rm -f hongguo-ci'));
  assert.equal(removeStep && removeStep.if, 'always()', 'container must be removed even when the health check fails');
});

check('linux-desktop job builds and uploads the AppImage and deb candidates', () => {
  const job = workflow().jobs['linux-desktop'];
  assert.match(String(job['runs-on']), /^ubuntu/, 'linux-desktop must run on Ubuntu');
  assert.equal(job['timeout-minutes'], 30);
  const text = jobText(job);
  for (const needle of ['npm ci', 'npm run build:linux', '*.AppImage', '*.deb', 'ls -lh']) {
    assert.ok(text.includes(needle), `linux-desktop must contain: ${needle}`);
  }
  const upload = findStep(job, step => step.uses && step.uses.startsWith('actions/upload-artifact@') && step.with && step.with.name === 'hongguo-linux-desktop-candidate');
  assert.ok(upload, 'linux-desktop must upload hongguo-linux-desktop-candidate');
  assert.equal(upload.with.archive, true);
  assert.equal(upload.with['if-no-files-found'], 'error');
  const uploadPath = String(upload.with.path || '');
  assert.ok(uploadPath.includes('dist/*.AppImage') && uploadPath.includes('dist/*.deb'), 'linux artifact must include AppImage and deb files');
});

check('macos-desktop job stays unsigned and only packages on manual dispatch', () => {
  const { jobs, raw } = workflow();
  const job = jobs['macos-desktop'];
  // 常规静态检查在 Ubuntu 运行以避免 macOS 公共队列等待；仅手动 build_macos 时才占用 macOS runner。
  assert.ok(
    /macos-latest/.test(String(job['runs-on'])) && /inputs\.build_macos/.test(String(job['runs-on'])),
    'macos-desktop must reserve macos-latest only for manual build_macos dispatch'
  );
  assert.equal(job['timeout-minutes'], 40);
  const text = jobText(job);
  const staticStep = findStep(job, step => String(step.run || '').includes('scripts/check-platform-desktop-config.cjs'));
  assert.ok(staticStep && !staticStep.if, 'macos-desktop must always run the static desktop configuration check');
  for (const needle of [
    'scripts/setup-ffmpeg-mac.js',
    'electron-builder --mac',
    '--dir',
    '--publish never',
    'CSC_IDENTITY_AUTO_DISCOVERY',
    'ditto',
    'dist/macos-candidate',
  ]) {
    assert.ok(text.includes(needle), `macos-desktop must contain: ${needle}`);
  }
  for (const action of ['scripts/setup-ffmpeg-mac.js', 'electron-builder --mac', 'ditto']) {
    const step = findStep(job, item => String(item.run || '').includes(action));
    assert.ok(step, `missing macOS packaging step for ${action}`);
    assert.match(String(step.if || ''), /github\.event_name == 'workflow_dispatch' && inputs\.build_macos/,
      `macOS packaging step (${action}) must be gated on manual workflow_dispatch with build_macos`);
  }
  const upload = findStep(job, step => step.uses && step.uses.startsWith('actions/upload-artifact@') && step.with && step.with.name === 'hongguo-macos-desktop-candidate-unsigned');
  assert.ok(upload, 'macos-desktop must upload hongguo-macos-desktop-candidate-unsigned');
  assert.equal(upload.with.archive, true);
  assert.equal(upload.with['if-no-files-found'], 'error');
  assert.ok(String(upload.with.path || '').startsWith('dist/mac'), 'macOS artifact path must live under dist/mac*');
  assert.ok(!/secrets\.|CSC_LINK|APPLE_ID|APPLE_APP_SPECIFIC_PASSWORD|notarytool|\bnotarize\b/i.test(raw), 'workflow must not reference signing or notarization credentials');
});

check('Platform artifacts workflow never publishes releases', () => {
  const { raw } = workflow();
  assert.ok(!/--publish\s+always/.test(raw), 'workflow must not publish with --publish always');
  assert.ok(!/--publish(?!\s+never)/.test(raw), 'the only allowed publish mode is --publish never');
  assert.ok(!/\bgh release\b|actions\/create-release|softprops\/action-gh-release|softprops\/action-gh-release|ncipollo\/release-action/.test(raw), 'workflow must not create GitHub releases');
  assert.ok(!/secrets\./.test(raw), 'workflow must not reference repository secrets');
  assert.ok(!/\bcontents:\s*write\b|\bwrite-all\b/.test(raw), 'workflow must stay read-only');
});

check('Linux and macOS build limits are documented truthfully', () => {
  const docFile = 'docs/linux-desktop-build.md';
  assert.ok(exists(docFile), `${docFile} is missing`);
  const text = readText(docFile);
  for (const needle of ['build:linux', 'build:linux:dir', 'AppImage', 'deb', 'platform-artifacts.yml', 'FFmpeg', '未签名', '不构成正式支持', 'macOS', '未验证']) {
    assert.ok(text.includes(needle), `documentation must mention: ${needle}`);
  }
  assert.match(text, /未内置\s*FFmpeg/, 'documentation must state that Linux packages do not bundle FFmpeg');
  assert.match(text, /未签名|不签名/, 'documentation must state that artifacts are unsigned');
});

check('Container deployment files required by web-and-docker exist', () => {
  for (const file of ['Dockerfile', 'docker-compose.yml']) {
    assert.ok(exists(file), `${file} is required at the repository root by the web-and-docker job`);
  }
});

console.log(`\n${passed}/${passed + failures.length} platform desktop configuration checks passed (static only; electron-builder and Docker were not run)`);
if (failures.length) {
  console.error('Failed checks: ' + failures.join('; '));
  process.exitCode = 1;
}
