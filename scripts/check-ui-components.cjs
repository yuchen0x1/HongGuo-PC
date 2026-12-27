// Runs the Modern Cinema base component unit tests and guards the public API surface.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dir = path.join(root, 'src/ui');
const expected = ['Button', 'IconButton', 'Chip', 'SegmentedControl', 'SearchField', 'PageHeader', 'SectionHeader', 'PosterCard', 'Badge', 'ProgressBar', 'EmptyState', 'Skeleton'];

const index = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
for (const name of expected) {
  const exported = new RegExp(`export \\{ default as ${name} \\} from '\\./${name}';`).test(index);
  if (!exported) throw new Error(`src/ui/index.js must export ${name}`);
  if (!fs.existsSync(path.join(dir, `${name}.jsx`))) throw new Error(`src/ui/${name}.jsx is missing`);
}
if (!fs.existsSync(path.join(dir, 'tokens.css'))) throw new Error('src/ui/tokens.css is missing');
if (!fs.existsSync(path.join(dir, 'ui.css'))) throw new Error('src/ui/ui.css is missing');

const result = spawnSync(process.execPath, ['--test', path.join('src/ui/__tests__/ui-components.test.mjs')], { cwd: root, stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status || 1);
console.log(`PASS Modern Cinema base components: ${expected.length} exports, tokens/ui stylesheets and unit tests`);
