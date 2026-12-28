'use strict';

// Development-only static guard for cross-platform boundaries (S3 rule R2/R3/R4).
// It parses source with esbuild (never executes application code) and freezes
// existing direct Electron/Node debt in platform-boundary-baseline.json.
// New or modified files must have zero violations; this lint cannot prove
// business-rule placement, design tokens, accessibility or runtime behavior.
const fs = require('node:fs');
const path = require('node:path');
const { scanProject, makeBaseline, evaluateBaseline, RULES_VERSION } = require('./platform-boundary-rules.cjs');
const { runTests } = require('./platform-boundary-rules.test.cjs');

const root = path.resolve(__dirname, '..');
const baselinePath = path.join(__dirname, 'platform-boundary-baseline.json');
const writeBaseline = process.argv.includes('--write-baseline');

const ruleTests = runTests();
const results = scanProject(root);
const files = Object.keys(results);
const legacyCurrent = files.filter(file => results[file].violations.length);

if (writeBaseline) {
  const next = makeBaseline(results);
  fs.writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  console.log(`platform boundary baseline written: ${Object.keys(next.files).length} legacy files, rules v${RULES_VERSION}`);
}

if (!fs.existsSync(baselinePath)) {
  console.error('FAIL platform boundaries: baseline missing; run node scripts/check-platform-boundaries.cjs --write-baseline once and review the diff');
  process.exit(1);
}

let baseline;
try {
  baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
} catch (error) {
  console.error(`FAIL platform boundaries: unreadable baseline (${error.message})`);
  process.exit(1);
}

const { errors, acceptedLegacy } = evaluateBaseline(results, baseline);
if (errors.length) {
  console.error(`FAIL platform boundaries: ${errors.length} file(s) violate S3 rules (see docs/modern-cinema-upgrade-plan.md R2-R4)`);
  for (const error of errors) console.error(`\n${error}`);
  console.error('\nMigrate the listed file(s) through src/services or an injected adapter; do not add exceptions to the baseline.');
  process.exit(1);
}

console.log(`PASS platform boundaries: ${files.length} files scanned, ${acceptedLegacy.length} frozen legacy file(s), 0 new/modified violations, ${ruleTests} rule tests`);
