const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const playbackRequested = args.includes('--playback');
const directoryArgument = name => {
  const index = args.indexOf(name);
  if (index < 0) return '';
  if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(name + ' requires a directory');
  return path.resolve(root, args[index + 1]);
};
const output = directoryArgument('--output-dir') || path.join(root, '.local', 'analysis', 's22', 'verification-' + Date.now());
const profile = directoryArgument('--profile') || path.join(output, 'profile');
const receipt = path.join(output, 'evidence.json');
const redact = value => String(value).replace(/https?:\/\/[^\s"'<>]+/gi, '[URL omitted]')
  .replace(/((?:authorization|cookie|token|password|signature|content[_-]?key|spade[_-]?a)\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]');

if (args.includes('--help')) {
  console.log('Build first: npm run build:react');
  console.log('Usage: node scripts/verify-modern-cinema.cjs [--playback] [--output-dir directory] [--profile NEW-directory]');
  console.log('Runs the actual Electron application with isolated data. Close other test windows first.');
  console.log('Default: GUI only, no playback or downloads. --playback additionally tests a random real episode, muted.');
} else if (!process.versions.electron) {
  const { spawn } = require('node:child_process');
  if (!fs.existsSync(path.join(root, 'dist-react', 'index.html'))) throw new Error('Run npm run build:react before the GUI audit');
  if (fs.existsSync(profile)) throw new Error('Use a new --profile directory; existing application data must not be changed');
  fs.mkdirSync(path.join(profile, 'downloads'), { recursive: true });
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(profile, 'data.json'), JSON.stringify({ settings: {
    root: path.join(profile, 'downloads'), app_updates_enabled: false, watch_updates_enabled: false,
    watch_sequels_enabled: false, watch_notifications_enabled: false,
  } }, null, 2));
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.VITE_DEV_SERVER_URL;
  const child = spawn(require('electron'), [__filename, '--electron-child', '--output-dir', output, '--profile', profile,
    ...(playbackRequested ? ['--playback'] : [])], { cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const logs = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr']) child[stream].on('data', chunk => {
    logs[stream] = (logs[stream] + chunk.toString()).slice(-262144);
  });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, 235000);
  child.on('error', error => { clearTimeout(timer); console.error(redact(error.message)); process.exitCode = 1; });
  child.on('close', code => {
    clearTimeout(timer);
    for (const stream of ['stdout', 'stderr']) fs.writeFileSync(path.join(output, stream + '.log'), redact(logs[stream]));
    if (!fs.existsSync(receipt)) fs.writeFileSync(receipt, JSON.stringify({
      gui: { status: 'blocked', checks: [] }, playback: { requested: playbackRequested, status: 'not-run' },
      limitations: [timedOut ? 'Electron exceeded the 235 second process budget'
        : 'Electron did not finish its audit; inspect redacted logs and check for another application instance'],
    }, null, 2));
    const result = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    console.log('GUI: ' + result.gui.status + '; playback: ' + result.playback.status + '; evidence: ' + receipt);
    console.log('Checks: ' + result.gui.checks.filter(check => check.status === 'passed').length + ' passed, '
      + result.gui.checks.filter(check => check.status === 'failed').length + ' failed, '
      + result.gui.checks.filter(check => check.status === 'blocked').length + ' blocked');
    process.exitCode = timedOut ? 1 : code || (result.gui.status === 'passed' ? 0 : 2);
  });
} else {
  const { app, BrowserWindow, nativeTheme, screen } = require('electron');
  const started = Date.now();
  const deadline = started + 220000;
  const evidence = {
    startedAt: new Date().toISOString(), runtime: { electron: process.versions.electron, chromium: process.versions.chrome, platform: process.platform },
    isolation: { profile, downloads: path.join(profile, 'downloads'), allWebContentsMuted: true, downloadActions: 0 },
    gui: { status: 'running', checks: [], screenshots: [], responsive: [], observedStates: [] },
    playback: { requested: playbackRequested, status: playbackRequested ? 'pending' : 'not-requested', mediaStartedEvents: 0, checks: [] },
    limitations: ['Source-build Electron acceptance; does not establish packaged installer or whole-episode acceptance',
      'Real upstream responses vary; unavailable data and unobserved states are recorded as blocked',
      'Controls and APIs are real; no API response or UI fixture is substituted'], errors: [],
  };
  let window;
  let selectedCard = 0;
  let selectedTitle = '';
  const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
  const save = () => fs.writeFileSync(receipt, JSON.stringify(evidence, (_key, value) => typeof value === 'string' ? redact(value) : value, 2));
  const record = (name, status, details, area = 'gui') => { evidence[area].checks.push({ name, status, details }); save(); };
  const ensure = (condition, name, details, area = 'gui') => record(name, condition ? 'passed' : 'failed', details, area);
  const bounded = async (promise, milliseconds, label) => {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + ': time budget exceeded')), Math.max(1, Math.min(milliseconds, deadline - Date.now())));
      })]);
    } finally { clearTimeout(timer); }
  };
  const evaluate = code => bounded(window.webContents.executeJavaScript(code, true), 6000, 'Renderer evaluation');
  const until = async (check, label, timeout = 10000) => {
    const limit = Math.min(deadline, Date.now() + timeout);
    while (Date.now() < limit) {
      const value = await check();
      if (value) return value;
      await sleep(100);
    }
    throw new Error('Timed out waiting for ' + label);
  };
  const visible = selector => evaluate('!![...document.querySelectorAll(' + JSON.stringify(selector) + ')].find(element => element.getClientRects().length)');
  const key = async (keyCode, modifiers = []) => {
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(60);
  };
  const point = async (selector, index = 0) => evaluate('(() => {'
    + 'const element = [...document.querySelectorAll(' + JSON.stringify(selector) + ')].filter(item => item.getClientRects().length)[' + index + '];'
    + 'if (!element) throw new Error("Visible control unavailable");'
    + 'element.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" }); const bounds = element.getBoundingClientRect();'
    + 'return { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) }; })()');
  const click = async (selector, index = 0) => {
    const position = await point(selector, index);
    window.webContents.sendInputEvent({ type: 'mouseMove', ...position });
    window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...position });
    window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...position });
    await sleep(100);
  };
  const clickText = async (selector, text) => {
    const index = await evaluate('[...document.querySelectorAll(' + JSON.stringify(selector) + ')].filter(element => element.getClientRects().length)'
      + '.findIndex(element => element.textContent.trim().includes(' + JSON.stringify(text) + '))');
    if (index < 0) throw new Error('Control unavailable: ' + text);
    await click(selector, index);
  };
  const page = name => evaluate('document.querySelector(".main-content:not([hidden])")?.dataset.page === ' + JSON.stringify(name));
  const navigate = async name => {
    if (await page(name)) return;
    await click('[data-nav-page="' + name + '"]');
    await until(() => page(name), name + ' navigation', 3500);
  };
  const capture = async name => {
    const filename = name + '.png';
    fs.writeFileSync(path.join(output, filename), (await bounded(window.webContents.capturePage(), 6000, 'Screenshot')).toPNG());
    evidence.gui.screenshots.push(filename);
  };
  const setTheme = async preference => {
    await navigate('settings');
    await until(() => visible('#appearance-theme'), 'theme control');
    const option = await evaluate('[...document.querySelector("#appearance-theme").options].findIndex(item => item.value === ' + JSON.stringify(preference) + ')');
    if (option < 0) throw new Error('Requested theme is unavailable');
    await evaluate('document.querySelector("#appearance-theme").focus()');
    await key('HOME');
    for (let index = 0; index < option; index++) await key('DOWN');
    await key('ENTER');
    await until(() => evaluate('document.querySelector("#appearance-theme").value === ' + JSON.stringify(preference)), 'theme preference', 2500);
    const expected = preference === 'system' ? nativeTheme.shouldUseDarkColors ? 'dark' : 'light' : preference;
    await until(() => evaluate('document.documentElement.dataset.theme === ' + JSON.stringify(expected)), 'rendered theme', 3000);
    await sleep(200);
  };
  const tokens = () => evaluate('(() => { const style = getComputedStyle(document.documentElement); return {'
    + 'theme: document.documentElement.dataset.theme, accent: style.getPropertyValue("--mc-accent").trim(),'
    + 'legacyAccent: style.getPropertyValue("--accent").trim(), focus: style.getPropertyValue("--mc-focus-ring").trim(),'
    + 'space: style.getPropertyValue("--mc-space-4").trim(), surface: style.getPropertyValue("--mc-surface").trim() }; })()');
  const openDetail = async (inspect = false) => {
    await navigate('browse');
    await until(() => visible('.browse-card'), 'real discovery catalogue', 25000);
    const cards = await evaluate('[...document.querySelectorAll(".browse-card")].filter(element => element.getClientRects().length).map(element => element.textContent.trim().slice(0, 100))');
    if (inspect || selectedCard >= cards.length) selectedCard = Math.floor(Math.random() * cards.length);
    selectedTitle = cards[selectedCard];
    if (inspect) await evaluate('void (window.__modernCinemaAuditTrigger = [...document.querySelectorAll(".browse-card")].filter(item => item.getClientRects().length)[' + selectedCard + '])');
    await click('.browse-card', selectedCard);
    await until(() => visible('.browse-drawer'), 'real catalogue drawer', 3000);
    await until(() => visible('.browse-drawer-foot'), 'real series directory', 20000);
    if (inspect) {
      await key('TAB');
      const inside = await evaluate('document.querySelector(".browse-drawer").contains(document.activeElement)');
      await key('TAB', ['shift']);
      ensure(inside && await evaluate('document.querySelector(".browse-drawer").contains(document.activeElement)'), 'drawer forward and reverse Tab containment', {});
      await capture('real-series-drawer');
      await key('ESC');
      await until(async () => !(await visible('.browse-drawer')), 'Escape closes drawer', 2500);
      ensure(await evaluate('document.activeElement === window.__modernCinemaAuditTrigger'), 'drawer Escape restores actual card focus', {});
      await click('.browse-card', selectedCard);
      await until(() => visible('.browse-drawer-foot'), 'reopened real series directory', 12000);
      await clickText('.browse-drawer button', '清空');
      const disabled = await evaluate('(() => { const element = [...document.querySelectorAll(".browse-drawer-foot button")].find(item => item.textContent.includes("下载选中"));'
        + 'return element ? { disabled: element.disabled, text: element.textContent.trim(), opacity: getComputedStyle(element).opacity } : null; })()');
      if (disabled?.disabled) {
        await clickText('.browse-drawer-foot button', '下载选中');
        ensure(await visible('.browse-drawer') && await page('browse'), 'disabled download control ignores real activation', disabled);
      } else record('disabled download control', 'blocked', 'The live drawer did not expose a disabled selection button');
    }
    await clickText('.browse-drawer-foot button', '剧集详情');
    await until(() => page('detail'), 'independent detail route', 3500);
    await until(() => visible('.detail-episode-grid, .detail-page--empty'), 'real detail response', 18000);
    if (await visible('.detail-page--empty')) throw new Error('The real detail interface returned an error or empty state');
    return evaluate('({ title: document.querySelector(".detail-page h1, .detail-page h2")?.textContent.trim(), episodes: document.querySelectorAll(".detail-episode").length })');
  };
  const matrix = async (theme, name) => {
    for (const [width, height, zoom] of [[900, 620, 1], [900, 620, 1.5], [1100, 760, 1], [1440, 900, 1]]) {
      window.setBounds({ width, height });
      window.webContents.setZoomFactor(zoom);
      await sleep(220);
      const metrics = await evaluate('(() => { const current = document.querySelector(".main-content:not([hidden])"); return {'
        + 'viewport: { width: innerWidth, height: innerHeight }, bodyOverflow: document.body.scrollWidth > innerWidth + 2,'
        + 'rootOverflow: document.documentElement.scrollWidth > innerWidth + 2, pageOverflow: current.scrollWidth > current.clientWidth + 2,'
        + 'textPresent: !!current.innerText.trim(), components: current.querySelectorAll("[class*=mc-]").length }; })()');
      const sample = { theme, page: name, requested: { width, height, zoom }, bounds: window.getBounds(), zoom: window.webContents.getZoomFactor(), ...metrics };
      evidence.gui.responsive.push(sample);
      ensure(metrics.textPresent && !metrics.rootOverflow && !metrics.bodyOverflow && !metrics.pageOverflow, theme + '/' + name + '/' + width + '/' + zoom + ': layout', sample);
      await capture(theme + '-' + name + '-' + width + '-' + Math.round(zoom * 100));
    }
    window.webContents.setZoomFactor(1);
  };
  const controlStates = async () => {
    await navigate('home');
    const selector = '.home-header-actions .mc-btn:not(:disabled)';
    if (!(await visible(selector))) { record('button hover/focus/active', 'blocked', 'Home does not expose a visible component button'); return; }
    window.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 });
    await sleep(220);
    const normal = await evaluate('(() => { const style = getComputedStyle(document.querySelector(' + JSON.stringify(selector) + ')); return { background: style.backgroundColor, transform: style.transform }; })()');
    const position = await point(selector);
    window.webContents.sendInputEvent({ type: 'mouseMove', ...position });
    await sleep(220);
    const hovered = await evaluate('(() => { const element = document.querySelector(' + JSON.stringify(selector) + '); return { matches: element.matches(":hover"), background: getComputedStyle(element).backgroundColor }; })()');
    ensure(hovered.matches && hovered.background !== normal.background, 'button hover uses real pointer state', { normal, hovered });
    window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...position });
    await sleep(220);
    const active = await evaluate('(() => { const element = document.querySelector(' + JSON.stringify(selector) + '); return { matches: element.matches(":active"), transform: getComputedStyle(element).transform }; })()');
    window.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 });
    window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: 2, y: 2 });
    ensure(active.matches && active.transform !== normal.transform, 'button active uses real pressed state', active);
    await evaluate('document.querySelector(' + JSON.stringify(selector) + ').focus()');
    await key('TAB');
    await key('TAB', ['shift']);
    const focus = await evaluate('(() => { const element = document.activeElement; const style = getComputedStyle(element); return {'
      + 'component: element.classList.contains("mc-btn"), focusVisible: element.matches(":focus-visible"), outline: style.outlineStyle, width: style.outlineWidth }; })()');
    ensure(focus.component && focus.focusVisible && focus.outline !== 'none' && parseFloat(focus.width) > 0, 'component keyboard focus ring', focus);
    if (await visible('.home-hot-actions button')) await clickText('.home-hot-actions button', '刷新');
  };
  const navigationChecks = async () => {
    await navigate('browse');
    await click('.sidebar-collapse-btn');
    ensure(await visible('.app-layout.sidebar-collapsed'), 'sidebar collapses', {});
    await click('.sidebar-collapse-btn');
    ensure(!(await visible('.app-layout.sidebar-collapsed')), 'sidebar expands', {});
    await evaluate('document.querySelector(".toolbar-search").focus()');
    await key('K', ['control']);
    await until(() => visible('.command-palette[role="dialog"]'), 'command palette', 3000);
    let contained = true;
    for (let index = 0; index < 5; index++) {
      await key('TAB', index % 2 ? ['shift'] : []);
      contained = contained && await evaluate('document.querySelector(".command-palette").contains(document.activeElement)');
    }
    await capture('command-palette-focus');
    await key('ESC');
    await until(async () => !(await visible('.command-palette')), 'Escape closes modal', 2500);
    ensure(contained && await evaluate('document.activeElement?.classList.contains("toolbar-search")'), 'modal Tab containment, Escape and focus restoration', { contained });
    const scroll = await evaluate('(() => { const current = document.querySelector(".main-content:not([hidden])"); const bounds = current.getBoundingClientRect();'
      + 'return { top: current.scrollTop, scrollable: current.scrollHeight > current.clientHeight + 20, x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) }; })()');
    if (scroll.scrollable) {
      window.webContents.sendInputEvent({ type: 'mouseMove', x: scroll.x, y: scroll.y });
      window.webContents.sendInputEvent({ type: 'mouseWheel', x: scroll.x, y: scroll.y, deltaX: 0, deltaY: scroll.top ? 360 : -360, canScroll: true });
      await sleep(350);
      const position = await evaluate('document.querySelector(".main-content:not([hidden])").scrollTop');
      ensure(position !== scroll.top, 'real wheel scroll changes scroll position', { before: scroll.top, after: position });
    } else record('real wheel scroll', 'blocked', 'The live response did not produce a scrollable catalogue');
  };
  const mediaState = () => evaluate('(() => { const video = document.querySelector(".main-content[data-page=player] video"); return video ? {'
    + 'paused: video.paused, time: video.currentTime, width: video.videoWidth, height: video.videoHeight, readyState: video.readyState,'
    + 'muted: video.muted, frames: video.getVideoPlaybackQuality?.().totalVideoFrames || 0 } : null; })()');
  const playback = async () => {
    await openDetail();
    const episodes = await evaluate('[...document.querySelectorAll(".detail-episode:not(:disabled)")].map(element => element.querySelector(".detail-episode__num")?.textContent.trim())');
    if (!episodes.length) throw new Error('No actual unlocked episode is available');
    const index = Math.floor(Math.random() * episodes.length);
    evidence.playback.selection = { title: selectedTitle, episode: episodes[index], method: 'Math.random over real catalogue and unlocked episodes' };
    await click('.detail-episode:not(:disabled)', index);
    await until(() => page('player'), 'episode click opens player', 8000);
    await until(async () => { const value = await mediaState(); return value && value.width > 0 && value.readyState >= 2 && value.frames > 0; }, 'real decoded first frame', 45000);
    const first = await mediaState();
    if (first.paused && await visible('.player-controls button[aria-label="播放"]:not(:disabled)')) await click('.player-controls button[aria-label="播放"]:not(:disabled)');
    await until(async () => { const value = await mediaState(); return value && value.time > first.time + 0.5; }, 'playback time advances', 12000);
    const advanced = await mediaState();
    ensure(advanced.muted && window.webContents.isAudioMuted() && advanced.frames > 0 && advanced.time > first.time, 'real muted first frame and time advancement', { first, advanced }, 'playback');
    await capture('real-muted-playback');
    await evaluate('void (window.__modernCinemaAuditVideo = document.querySelector(".main-content[data-page=player] video"))');
    for (const name of ['home', 'browse', 'detail']) {
      if (name === 'detail') await openDetail(); else await navigate(name);
      await sleep(350);
      const retained = await evaluate('(() => { const video = document.querySelector(".main-content[data-page=player] video"); return {'
        + 'sameInstance: video === window.__modernCinemaAuditVideo, paused: video?.paused === true, muted: video?.muted === true, time: video?.currentTime }; })()');
      ensure(retained.sameInstance && retained.paused && retained.muted, 'player retained and paused on ' + name, retained, 'playback');
    }
    await click('.detail-back');
    await until(() => page('browse'), 'detail returns to discovery', 4000);
    await navigate('home');
    if (await visible('.home-continue-detail')) {
      await click('.home-continue-detail');
      await until(() => page('detail'), 'history detail navigation', 4000);
      await until(() => visible('.detail-episode-grid, .detail-page--empty'), 'resume detail response', 18000);
      const resume = await evaluate('[...document.querySelectorAll(".detail-page .mc-btn")].some(element => element.textContent.includes("继续观看"))');
      ensure(resume, 'detail exposes actual saved resume action', {}, 'playback');
      if (resume) {
        await clickText('.detail-page .mc-btn', '继续观看');
        await until(() => page('player'), 'resume navigation', 8000);
        await until(async () => { const value = await mediaState(); return value && value.frames > 0 && value.width > 0; }, 'resumed first frame', 25000);
        record('resume decodes real frame', 'passed', await mediaState(), 'playback');
      }
    } else record('saved resume action', 'blocked', 'No saved history entry was exposed during the bounded playback sample', 'playback');
    evidence.playback.status = evidence.playback.checks.some(check => check.status === 'failed') ? 'failed'
      : evidence.playback.checks.some(check => check.status === 'blocked') ? 'partial' : 'passed';
  };

  fs.mkdirSync(output, { recursive: true });
  app.commandLine.appendSwitch('user-data-dir', profile);
  app.commandLine.appendSwitch('autoplay-policy', 'document-user-activation-required');
  app.commandLine.appendSwitch('mute-audio');
  app.setPath('userData', profile);
  app.on('web-contents-created', (_event, contents) => {
    contents.setAudioMuted(true);
    contents.on('media-started-playing', () => {
      evidence.playback.mediaStartedEvents++;
      evidence.isolation.allWebContentsMuted = evidence.isolation.allWebContentsMuted && contents.isAudioMuted();
    });
    contents.on('render-process-gone', (_event, details) => evidence.errors.push({ kind: 'renderer', reason: details.reason }));
  });
  const watchdog = setTimeout(() => {
    record('global audit budget', 'blocked', 'Audit exceeded its 220 second budget');
    evidence.gui.status = 'blocked';
    save();
    app.exit(2);
  }, 220000);
  try { require(path.join(root, 'main.js')); } catch (error) {
    record('real main process starts', 'failed', error.message);
    evidence.gui.status = 'failed';
    save();
    app.exit(1);
  }
  app.whenReady().then(async () => {
    try {
      window = await until(() => BrowserWindow.getAllWindows().find(candidate => !candidate.isDestroyed()), 'real application BrowserWindow', 25000);
      window.webContents.setAudioMuted(true);
      window.webContents.setBackgroundThrottling(false);
      window.showInactive();
      window.webContents.on('console-message', (_event, details) => {
        if (details?.level === 'error') evidence.errors.push({ kind: 'console', message: redact(details.message).slice(0, 400) });
      });
      await until(() => evaluate('document.readyState === "complete" && !!document.querySelector(".app-shell") && !document.querySelector("[data-splash-host]")'), 'actual application renderer', 30000);
      ensure(window.isVisible() && window.webContents.getURL().includes('/dist-react/index.html'), 'visible real Electron window loads built renderer', { visible: window.isVisible(), builtRenderer: window.webContents.getURL().includes('/dist-react/index.html') });
      evidence.display = { workArea: screen.getPrimaryDisplay().workArea, scaleFactor: screen.getPrimaryDisplay().scaleFactor };
      await evaluate('(() => { window.__modernCinemaAuditStates = []; const observe = () => {'
        + 'for (const selector of [".mc-btn[aria-busy=true]", ".mc-btn:disabled", ".mc-skeleton", ".browse-loading-state", ".detail-page[role=status]"]) {'
        + 'const element = [...document.querySelectorAll(selector)].find(item => item.getClientRects().length);'
        + 'if (element && !window.__modernCinemaAuditStates.some(state => state.selector === selector)) window.__modernCinemaAuditStates.push({ selector,'
        + 'disabled: element.disabled === true, busy: element.getAttribute("aria-busy"), spinner: !!element.querySelector(".mc-btn__spinner"), opacity: getComputedStyle(element).opacity, at: Date.now() }); }'
        + 'document.querySelectorAll("video,audio").forEach(media => { media.muted = true; }); };'
        + 'new MutationObserver(observe).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-busy", "disabled", "class"] }); observe(); })()');
      let lightTokens;
      let detailAvailable = true;
      for (const theme of ['light', 'dark']) {
        await setTheme(theme);
        const values = await tokens();
        ensure(values.theme === theme && values.accent && values.focus && values.space && values.accent === values.legacyAccent, theme + ': semantic tokens are computed', values);
        if (lightTokens) ensure(values.surface !== lightTokens.surface, 'semantic surfaces follow theme changes', { light: lightTokens.surface, dark: values.surface });
        else lightTokens = values;
        window.webContents.setZoomFactor(1);
        window.setBounds({ width: 1440, height: 900 });
        await controlStates();
        await matrix(theme, 'home');
        await navigate('browse');
        if (theme === 'light') {
          try {
            const detail = await openDetail(true);
            ensure(detail.episodes > 0, 'random real catalogue opens populated independent detail', { selectedTitle, ...detail });
            await click('.detail-back');
            await until(() => page('browse'), 'detail return navigation', 4000);
            record('detail back returns to discovery', 'passed', {});
          } catch (error) {
            detailAvailable = false;
            record('real catalogue and detail', 'blocked', error.message);
            evidence.limitations.push('Detail and optional playback depend on real catalogue availability');
            if (await visible('.browse-drawer')) await key('ESC');
          }
          await navigationChecks();
        }
        await matrix(theme, 'browse');
        if (detailAvailable) {
          try { await openDetail(); await matrix(theme, 'detail'); }
          catch (error) { record(theme + ': real detail matrix', 'blocked', error.message); }
        }
      }
      window.webContents.setZoomFactor(1);
      window.setBounds({ width: 1100, height: 760 });
      await setTheme('system');
      const systemThemes = [];
      for (const source of ['light', 'dark']) {
        nativeTheme.themeSource = source;
        await until(() => evaluate('document.documentElement.dataset.theme === ' + JSON.stringify(source)), 'system theme follows native theme', 3500);
        systemThemes.push(await tokens());
      }
      ensure(systemThemes[0].surface !== systemThemes[1].surface, 'system preference follows native theme and resolves component tokens', systemThemes);
      nativeTheme.themeSource = 'system';
      if (playbackRequested && detailAvailable) {
        try { await playback(); } catch (error) { evidence.playback.status = 'blocked'; record('real playback sample', 'blocked', error.message, 'playback'); }
      } else if (playbackRequested) evidence.playback.status = 'blocked';
      evidence.gui.observedStates = await evaluate('window.__modernCinemaAuditStates');
      const states = evidence.gui.observedStates;
      const busy = states.find(state => state.selector === '.mc-btn[aria-busy=true]');
      if (busy) ensure(busy.disabled && busy.spinner, 'real loading button disables duplicate activation and exposes busy spinner', busy);
      else record('real loading button', 'blocked', 'No aria-busy component button was observed during actual requests; no fixture state was injected');
      if (states.some(state => /skeleton|loading-state|role/.test(state.selector))) record('real request exposes skeleton or loading status', 'passed', states);
      else record('real request loading state', 'blocked', 'Upstream responses completed before a loading state could be observed');
      if (!playbackRequested) ensure(evidence.playback.mediaStartedEvents === 0, 'default GUI mode never starts media', { mediaStartedEvents: evidence.playback.mediaStartedEvents });
      ensure(evidence.isolation.allWebContentsMuted && window.webContents.isAudioMuted(), 'all observed application media remains muted', evidence.isolation);
    } catch (error) {
      record('audit execution', 'failed', error.message);
      evidence.errors.push({ kind: 'audit', message: redact(error.message) });
      if (window && !window.isDestroyed()) await capture('failure').catch(() => {});
    } finally {
      clearTimeout(watchdog);
      if (window && !window.isDestroyed()) await evaluate('document.querySelectorAll("video,audio").forEach(media => { media.muted = true; media.pause(); })').catch(() => {});
      evidence.finishedAt = new Date().toISOString();
      evidence.elapsedMs = Date.now() - started;
      evidence.gui.status = evidence.gui.checks.some(check => check.status === 'failed') ? 'failed'
        : evidence.gui.checks.some(check => check.status === 'blocked') ? 'partial' : 'passed';
      evidence.limitations.push('Playback covers only sampled first-frame, progressing time and navigation; no whole-episode, feed handoff, audio-output or installer acceptance');
      save();
      const exitCode = evidence.gui.status === 'failed' || evidence.playback.status === 'failed' ? 1
        : evidence.gui.status !== 'passed' || playbackRequested && evidence.playback.status !== 'passed' ? 2 : 0;
      if (window && !window.isDestroyed()) window.destroy();
      app.exit(exitCode);
    }
  });
}
