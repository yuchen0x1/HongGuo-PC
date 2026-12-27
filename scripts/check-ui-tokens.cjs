// Guards the Modern Cinema token layer: legacy variables stay intact, palette matches the
// design spec, every --mc-* alias resolves to a real legacy variable and ui.css has no
// raw colours or viewport-sized fonts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const postcss = require('postcss');

const root = path.resolve(__dirname, '..');
const indexCss = postcss.parse(fs.readFileSync(path.join(root, 'src/index.css'), 'utf8'));
const tokensCss = postcss.parse(fs.readFileSync(path.join(root, 'src/ui/tokens.css'), 'utf8'));
const uiCss = postcss.parse(fs.readFileSync(path.join(root, 'src/ui/ui.css'), 'utf8'));

function declarations(css, selector) {
  const rule = css.nodes.find(node => node.type === 'rule' && node.selector === selector);
  assert(rule, `rule exists: ${selector}`);
  const result = {};
  rule.walkDecls(/^--/, declaration => { result[declaration.prop] = declaration.value; });
  return result;
}

// 1. 旧变量一个都不能少（浅色块全部保留；深色块保留原有 82 个覆写）。
const LIGHT_LEGACY = `--poster-width --poster-scale --bg --sidebar-bg --sidebar-hover --primary --primary-hover --accent --accent-hover --accent-soft --text --text-primary --text-sub --text-secondary --text-tertiary --text-muted --action-bg --action-hover-bg --action-text --control-border --card-bg --bg-canvas --bg-subtle --bg-inset --bg-elevated --bg-sidebar --bg-primary --bg-secondary --bg-card --bg-tertiary --bg-hover --bg-input --border --border-default --border-muted --border-strong --border-color --success --danger --warning --info --accent-text --accent-border --sidebar-active --danger-bg --danger-border --danger-fill --danger-hover --success-bg --success-border --success-fill --status-fill-text --toast-neutral-bg --toast-neutral-border --toast-neutral-text --focus-ring --focus-soft --selection --scrim --scrim-strong --skeleton --scroll-thumb --tech-blue --tech-violet --tech-blue-soft --tech-violet-soft --font-ui --space-1 --space-2 --space-3 --space-4 --space-5 --space-6 --space-8 --space-10 --space-12 --disabled-opacity --fs-xs --fs-sm --fs-base --fs-md --fs-section --fs-lg --fs-xl --fs-title --fs-hero --fs-display --radius-xs --radius-sm --radius --radius-lg --radius-xl --radius-pill --shadow-sm --shadow-md --shadow-lg --shadow-card --shadow-card-hover --glow-primary --glass-bg --glass-border --glass-blur --glass-surface --glass-surface-strong --glass-surface-weak --glass-edge --glass-edge-line --glass-blur-lg --glass-blur-sm --glass-saturate --glass-shadow --glass-shadow-lg --glass-glow --ease-out --ease-in-out --dur-fast --dur --dur-slow --dur-page --sidebar-w --sidebar-w-collapsed --toolbar-h --content-wide --content-standard --content-reading --page-pad-x --page-pad-y --control-h --control-h-compact`.split(' ');
const LIGHT_COUNT = 129;
assert.equal(LIGHT_LEGACY.length, LIGHT_COUNT, 'legacy baseline list stays complete');
const DARK_LEGACY = `--bg --bg-canvas --sidebar-bg --sidebar-hover --sidebar-active --primary --primary-hover --accent --accent-hover --accent-soft --accent-text --accent-border --text --text-primary --text-sub --text-secondary --text-tertiary --text-muted --action-bg --action-hover-bg --action-text --control-border --card-bg --bg-subtle --bg-inset --bg-elevated --bg-sidebar --bg-primary --bg-secondary --bg-card --bg-tertiary --bg-hover --bg-input --border --border-default --border-muted --border-strong --border-color --success --danger --warning --info --danger-bg --danger-border --danger-fill --danger-hover --success-bg --success-border --toast-neutral-bg --toast-neutral-border --toast-neutral-text --focus-ring --focus-soft --selection --scrim --scrim-strong --skeleton --scroll-thumb --tech-blue --tech-violet --tech-blue-soft --tech-violet-soft --shadow-sm --shadow-md --shadow-lg --shadow-card --shadow-card-hover --glow-primary --glass-bg --glass-border --glass-blur --glass-surface --glass-surface-strong --glass-surface-weak --glass-edge --glass-edge-line --glass-blur-lg --glass-blur-sm --glass-saturate --glass-shadow --glass-shadow-lg --glass-glow`.split(' ');

const light = declarations(indexCss, ':root');
const dark = declarations(indexCss, ':root[data-theme="dark"]');
for (const name of LIGHT_LEGACY) assert.ok(name in light, `legacy light variable must survive: ${name}`);
for (const name of DARK_LEGACY) assert.ok(name in dark, `legacy dark variable must survive: ${name}`);
assert.equal(Object.keys(dark).length, DARK_LEGACY.length, 'dark theme keeps its original override set');
console.log(`PASS legacy tokens preserved: ${LIGHT_LEGACY.length} light, ${DARK_LEGACY.length} dark overrides`);

// 2. Modern Cinema 浅色调色板（暖灰底 / 白色内容区 / 深炭文字 / 珊瑚红强调）。
const palette = {
  '--bg-canvas': '#faf9f7', '--bg-elevated': '#ffffff', '--bg-sidebar': '#f0eeeb',
  '--text-primary': '#252523', '--text-secondary': '#686661',
  '--border-default': '#e4e1dc', '--accent': '#c8383d', '--accent-hover': '#ae2b31',
  '--accent-soft': '#fae9e7', '--accent-text': '#a82a30', '--action-bg': '#c8383d',
  '--action-text': '#ffffff', '--success': '#33745c', '--danger': '#ba3438',
};
for (const [name, value] of Object.entries(palette)) {
  assert.equal(light[name], value, `Modern Cinema palette: ${name} must be ${value}`);
}
// 深色主题保持原 RED CINEMA 值，不被浅色改造波及。
assert.equal(dark['--accent'], '#e04459');
assert.equal(dark['--bg-canvas'], '#0a0c11');
console.log('PASS Modern Cinema palette: light theme updated, dark theme untouched');

// 3. --mc-* 是语义别名：只引用 index.css 既有变量，不写死颜色，且都能解析。
const mc = declarations(tokensCss, ':root');
const REQUIRED_MC = ['--mc-canvas', '--mc-surface', '--mc-surface-sunken', '--mc-sidebar', '--mc-text', '--mc-text-secondary', '--mc-text-muted', '--mc-text-on-accent', '--mc-accent', '--mc-accent-hover', '--mc-accent-soft', '--mc-accent-text', '--mc-accent-border', '--mc-success', '--mc-danger', '--mc-warning', '--mc-border', '--mc-border-strong', '--mc-focus-ring', '--mc-space-1', '--mc-space-2', '--mc-space-3', '--mc-space-4', '--mc-space-5', '--mc-space-6', '--mc-space-8', '--mc-radius-sm', '--mc-radius-md', '--mc-radius-lg', '--mc-radius-pill', '--mc-fs-caption', '--mc-fs-label', '--mc-fs-body', '--mc-fs-lead', '--mc-fs-section', '--mc-fs-title', '--mc-fs-hero', '--mc-dur-fast', '--mc-dur-base', '--mc-dur-slow', '--mc-poster-ratio'];
for (const name of REQUIRED_MC) assert.ok(name in mc, `semantic token must exist: ${name}`);
for (const [name, value] of Object.entries(mc)) {
  if (/^#[0-9a-f]{3,8}$/i.test(value) || /\b(?:rgb|hsl)a?\(/i.test(value)) {
    assert.fail(`semantic token ${name} must not hardcode a colour: ${value}`);
  }
  for (const reference of value.matchAll(/var\((--[\w-]+)\)/g)) {
    assert.ok(reference[1] in light, `semantic token ${name} references unknown legacy variable ${reference[1]}`);
  }
}
const GAP_TOKENS = ['--mc-accent', '--mc-canvas', '--mc-text', '--mc-text-on-accent', '--mc-danger-fill', '--mc-success-fill', '--mc-surface'];
for (const name of GAP_TOKENS) assert.ok(name in mc, `gap-fill token must exist: ${name}`);
// 深色主题无需重复定义 --mc-*：它们全部代理到会随主题切换的旧变量。
assert.equal(tokensCss.nodes.some(node => node.type === 'rule' && node.selector.includes('data-theme')), false, 'semantic layer must not fork dark theme values');
assert.equal((mc['--mc-dur-fast']), '150ms');
assert.equal(mc['--mc-dur-slow'], '220ms');
assert.equal(mc['--mc-poster-ratio'], '3 / 4');
console.log(`PASS semantic aliases: ${REQUIRED_MC.length} required --mc-* tokens resolve to legacy variables`);

// 4. ui.css 只消费 --mc-*：无颜色字面量、无未定义变量、字号不随视口变化、包含减少动效分支。
const definedMc = new Set(Object.keys(mc));
const declared = new Set();
uiCss.walkDecls(declaration => { declared.add(declaration.prop); });
let ruleCount = 0;
uiCss.walkRules(rule => {
  ruleCount++;
  rule.walkDecls(declaration => {
    if (declaration.prop.startsWith('--')) return;
    const literal = declaration.value.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
    assert.equal(literal, null, `ui.css uses a raw colour in ${rule.selector}: ${declaration.value}`);
    for (const reference of declaration.value.matchAll(/var\((--[\w-]+)\)/g)) {
      assert.ok(definedMc.has(reference[1]), `${rule.selector} references undefined token ${reference[1]}`);
      assert.ok(reference[1].startsWith('--mc-'), `${rule.selector} must consume --mc-* tokens, got ${reference[1]}`);
    }
    if (/^font(-size)?$/.test(declaration.prop)) {
      assert.equal(/[0-9.]+(?:vw|vh|vmin|vmax)/.test(declaration.value), false, 'font size must not follow viewport');
    }
  });
});
assert.ok(ruleCount > 20, 'ui.css contains the base component rules');
assert.ok(uiCss.toString().includes('@media (prefers-reduced-motion: reduce)'), 'reduced motion branch is present');
console.log(`PASS ui.css contract: ${ruleCount} rules use only --mc-* tokens, no raw colours, reduced motion covered`);
