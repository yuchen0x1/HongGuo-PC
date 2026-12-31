const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { availableRelease } = require('../src/native/app-update');

// JSON.parse silently keeps the last duplicate key; an appended second "overrides"
// block once dropped earlier security pins without any error. Reject duplicates anywhere.
function assertNoDuplicateJsonKeys(text, label) {
  let pos = 0;
  const readString = () => {
    if (text[pos] !== '"') throw new Error(`${label}: expected string at ${pos}`);
    let end = pos + 1;
    while (end < text.length) {
      if (text[end] === '\\') end += 2;
      else if (text[end] === '"') break;
      else end++;
    }
    const raw = text.slice(pos, end + 1);
    pos = end + 1;
    return JSON.parse(raw);
  };
  const skipWhitespace = () => { while (pos < text.length && /\s/.test(text[pos])) pos++; };
  const walk = () => {
    skipWhitespace();
    const ch = text[pos];
    if (ch === '{') {
      pos++;
      const keys = new Set();
      skipWhitespace();
      if (text[pos] === '}') { pos++; return; }
      for (;;) {
        skipWhitespace();
        const key = readString();
        if (keys.has(key)) throw new Error(`${label}: duplicate JSON key "${key}"`);
        keys.add(key);
        skipWhitespace();
        if (text[pos] !== ':') throw new Error(`${label}: expected ':' at ${pos}`);
        pos++;
        walk();
        skipWhitespace();
        if (text[pos] === ',') { pos++; continue; }
        if (text[pos] === '}') { pos++; return; }
        throw new Error(`${label}: expected ',' or '}' at ${pos}`);
      }
    } else if (ch === '[') {
      pos++;
      skipWhitespace();
      if (text[pos] === ']') { pos++; return; }
      for (;;) {
        walk();
        skipWhitespace();
        if (text[pos] === ',') { pos++; continue; }
        if (text[pos] === ']') { pos++; return; }
        throw new Error(`${label}: expected ',' or ']' at ${pos}`);
      }
    } else if (ch === '"') {
      readString();
    } else {
      while (pos < text.length && !/[\s,\]}]/.test(text[pos])) pos++;
    }
  };
  walk();
  skipWhitespace();
  if (pos !== text.length) throw new Error(`${label}: trailing content at ${pos}`);
}

assert.throws(() => assertNoDuplicateJsonKeys('{"a":1,"a":2}', 'sample'), /duplicate JSON key "a"/);
assert.throws(() => assertNoDuplicateJsonKeys('{"a":{"b":1,"b":2}}', 'sample'), /duplicate JSON key "b"/);
assert.doesNotThrow(() => assertNoDuplicateJsonKeys('{"a":1,"b":[{"c":2}]}', 'sample'));
const packageText = fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8');
assertNoDuplicateJsonKeys(packageText, 'package.json');

const ordered = ['1.7', '1.8', '1.9', '1.71', '1.74', '1.75', '1.75.1', '1.76', '1.99', '1.100', '2.0', '2.9', '3.0', '3.1', '3.2', '3.3', '3.4', '3.5', '3.6', '3.7', '3.8', '3.9', '4.0', '4.1', '4.2', '4.3', '4.4', '4.5', '4.6', '4.7', '4.8', '4.9', '5.0', '5.1', '5.2', '5.3', '5.4', '5.5', '6.0', '6.1', '6.2', '6.3', '6.4', '6.5', '6.6', '6.7', '6.8', '6.9', '6.10', '6.11', '6.12', '6.13', '6.14', '6.15', '6.16', '6.17', '6.18', '6.19', '6.20', '6.21', '6.22', '6.23', '6.24', '6.25', '6.26', '6.27', '6.28', '6.29', '6.30', '6.31', '6.32'];
ordered.push('6.33', '6.34', '6.35', '6.36', '6.37', '6.38', '6.39', '6.40', '6.41', '6.42', '6.43', '6.44', '6.45', '6.46', '6.47', '6.48', '6.49', '6.50', '6.51', '6.52', '6.53');
ordered.push('6.54', '6.55', '6.56', '6.57', '6.58');
let checks = 0;
for (let current = 0; current < ordered.length; current++) {
  for (let next = 0; next < ordered.length; next++) {
    const release = availableRelease({ tag_name: `v${ordered[next]}` }, ordered[current]);
    assert.equal(release?.version || null, next > current ? ordered[next] : null,
      `${ordered[current]} to ${ordered[next]}`);
    checks++;
  }
}
for (const tag of ['v1.75', '1.75', 'v1.75.0', '1.75.0']) {
  assert.equal(availableRelease({ tag_name: tag }, '1.75.0'), null);
}
for (const tag of ['v1.76-beta.1', 'v1.76.0-beta.1', 'garbage', '1.76.0.1', '1.9007199254740992']) {
  assert.equal(availableRelease({ tag_name: tag }, '1.75.0'), null);
}
for (const flags of [{ prerelease: true }, { draft: true }]) {
  assert.equal(availableRelease({ tag_name: 'v2.0', ...flags }, '1.75.0'), null);
}
const pkg = require('../package.json');
const lock = require('../package-lock.json');
assert.equal(pkg.version, '6.58.0', 'Current source release target must be 6.58.0');
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const coreVersionSource = fs.readFileSync(path.join(__dirname, '../src/core/version.mjs'), 'utf8');
assert.match(coreVersionSource, new RegExp(`export const PRODUCT_VERSION = '${escapeRegExp(pkg.version)}';`),
  'src/core/version.mjs PRODUCT_VERSION must match package.json');
const androidModelsSource = fs.readFileSync(path.join(__dirname, '../clients/android/core/src/main/kotlin/com/hongguo/core/Models.kt'), 'utf8');
assert.match(androidModelsSource, new RegExp(`const val PRODUCT_VERSION: String = "${escapeRegExp(pkg.version)}"`),
  'Android core PRODUCT_VERSION must match package.json');
assert.equal(lock.version, pkg.version, 'Lockfile version must match the release');
assert.equal(lock.packages[''].version, pkg.version, 'Lockfile root package must match the release');
assert.match(pkg.version, /^\d+\.\d+\.0$/, 'Release versions use two public components and an internal zero patch');
const publicVersion = pkg.version.replace(/\.0$/, '');
assert.equal(availableRelease({ tag_name: 'v2.0' }, '1.80.0').version, '2.0');
assert.equal(availableRelease({ tag_name: 'v2.0' }, '2.0.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.1' }, '3.0.0').version, '3.1');
assert.equal(availableRelease({ tag_name: 'v3.1' }, '3.1.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.2' }, '3.1.0').version, '3.2');
assert.equal(availableRelease({ tag_name: 'v3.2' }, '3.2.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.3' }, '3.2.0').version, '3.3');
assert.equal(availableRelease({ tag_name: 'v3.3' }, '3.3.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.4' }, '3.3.0').version, '3.4');
assert.equal(availableRelease({ tag_name: 'v3.4' }, '3.4.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.5' }, '3.4.0').version, '3.5');
assert.equal(availableRelease({ tag_name: 'v3.5' }, '3.5.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.6' }, '3.5.0').version, '3.6');
assert.equal(availableRelease({ tag_name: 'v3.6' }, '3.6.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.7' }, '3.6.0').version, '3.7');
assert.equal(availableRelease({ tag_name: 'v3.7' }, '3.7.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.8' }, '3.7.0').version, '3.8');
assert.equal(availableRelease({ tag_name: 'v3.8' }, '3.8.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.9' }, '3.8.0').version, '3.9');
assert.equal(availableRelease({ tag_name: 'v3.9' }, '3.9.0'), null);
assert.equal(availableRelease({ tag_name: 'v4.0' }, '3.9.0').version, '4.0');
assert.equal(availableRelease({ tag_name: 'v4.1' }, '4.0.0').version, '4.1');
assert.equal(availableRelease({ tag_name: 'v4.2' }, '4.1.0').version, '4.2');
assert.equal(availableRelease({ tag_name: 'v4.3' }, '4.2.0').version, '4.3');
assert.equal(availableRelease({ tag_name: 'v4.4' }, '4.3.0').version, '4.4');
assert.equal(availableRelease({ tag_name: 'v4.5' }, '4.4.0').version, '4.5');
assert.equal(availableRelease({ tag_name: 'v4.6' }, '4.5.0').version, '4.6');
assert.equal(availableRelease({ tag_name: 'v4.7' }, '4.6.0').version, '4.7');
assert.equal(availableRelease({ tag_name: 'v4.8' }, '4.7.0').version, '4.8');
assert.equal(availableRelease({ tag_name: 'v4.9' }, '4.8.0').version, '4.9');
assert.equal(availableRelease({ tag_name: 'v5.0' }, '4.9.0').version, '5.0');
assert.equal(availableRelease({ tag_name: 'v5.1' }, '5.0.0').version, '5.1');
assert.equal(availableRelease({ tag_name: 'v5.2' }, '5.1.0').version, '5.2');
assert.equal(availableRelease({ tag_name: 'v5.3' }, '5.2.0').version, '5.3');
for (const current of ['5.3', '5.3.0']) {
  for (const tag of ['v5.3', '5.3', 'v5.3.0', '5.3.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const current of ['5.2', '5.2.0']) {
  for (const tag of ['v5.2', '5.2', 'v5.2.0', '5.2.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const current of ['5.1', '5.1.0']) {
  for (const tag of ['v5.1', '5.1', 'v5.1.0', '5.1.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const current of ['5.0', '5.0.0']) {
  for (const tag of ['v5.0', '5.0', 'v5.0.0', '5.0.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const artifact of [pkg.build.artifactName, pkg.build.portable.artifactName, pkg.build.nsis.artifactName, pkg.build.linux?.artifactName].filter(Boolean)) {
  assert(artifact.includes(`-${publicVersion}-`), 'Download filenames must contain the two-part release version');
  assert(!artifact.includes('${version}'), 'Raw internal versions must not leak into download filenames');
}
console.log(`PASS ${checks} version pairs, equivalent versions, invalid versions and unpublished releases`);

assert.equal(availableRelease({ tag_name: 'v5.4' }, '5.3.0').version, '5.4');
assert.equal(availableRelease({ tag_name: 'v5.4' }, '5.4.0'), null);
assert.equal(availableRelease({ tag_name: 'v5.5' }, '5.4.0').version, '5.5');
assert.equal(availableRelease({ tag_name: 'v5.5' }, '5.5.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.0' }, '5.5.0').version, '6.0');
assert.equal(availableRelease({ tag_name: 'v6.0' }, '6.0.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.1' }, '6.0.0').version, '6.1');
assert.equal(availableRelease({ tag_name: 'v6.1' }, '6.1.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.2' }, '6.1.0').version, '6.2');
assert.equal(availableRelease({ tag_name: 'v6.2' }, '6.2.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.3' }, '6.2.0').version, '6.3');
assert.equal(availableRelease({ tag_name: 'v6.3' }, '6.3.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.4' }, '6.3.0').version, '6.4');
assert.equal(availableRelease({ tag_name: 'v6.4' }, '6.4.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.5' }, '6.4.0').version, '6.5');
assert.equal(availableRelease({ tag_name: 'v6.5' }, '6.5.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.6' }, '6.5.0').version, '6.6');
assert.equal(availableRelease({ tag_name: 'v6.6' }, '6.6.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.7' }, '6.6.0').version, '6.7');
assert.equal(availableRelease({ tag_name: 'v6.7' }, '6.7.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.8' }, '6.7.0').version, '6.8');
assert.equal(availableRelease({ tag_name: 'v6.8' }, '6.8.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.9' }, '6.8.0').version, '6.9');
assert.equal(availableRelease({ tag_name: 'v6.9' }, '6.9.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.10' }, '6.9.0').version, '6.10');
assert.equal(availableRelease({ tag_name: 'v6.10' }, '6.10.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.11' }, '6.10.0').version, '6.11');
assert.equal(availableRelease({ tag_name: 'v6.11' }, '6.11.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.12' }, '6.11.0').version, '6.12');
assert.equal(availableRelease({ tag_name: 'v6.12' }, '6.12.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.13' }, '6.12.0').version, '6.13');
assert.equal(availableRelease({ tag_name: 'v6.13' }, '6.13.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.14' }, '6.13.0').version, '6.14');
assert.equal(availableRelease({ tag_name: 'v6.14' }, '6.14.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.15' }, '6.14.0').version, '6.15');
assert.equal(availableRelease({ tag_name: 'v6.15' }, '6.15.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.16' }, '6.15.0').version, '6.16');
assert.equal(availableRelease({ tag_name: 'v6.16' }, '6.16.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.17' }, '6.16.0').version, '6.17');
assert.equal(availableRelease({ tag_name: 'v6.17' }, '6.17.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.18' }, '6.17.0').version, '6.18');
assert.equal(availableRelease({ tag_name: 'v6.18' }, '6.18.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.19' }, '6.18.0').version, '6.19');
assert.equal(availableRelease({ tag_name: 'v6.19' }, '6.19.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.20' }, '6.19.0').version, '6.20');
assert.equal(availableRelease({ tag_name: 'v6.20' }, '6.20.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.22' }, '6.21.0').version, '6.22');
assert.equal(availableRelease({ tag_name: 'v6.22' }, '6.22.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.23' }, '6.22.0').version, '6.23');
assert.equal(availableRelease({ tag_name: 'v6.23' }, '6.23.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.30' }, '6.29.0').version, '6.30');
assert.equal(availableRelease({ tag_name: 'v6.30' }, '6.30.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.31' }, '6.30.0').version, '6.31');
assert.equal(availableRelease({ tag_name: 'v6.31' }, '6.31.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.32' }, '6.31.0').version, '6.32');
assert.equal(availableRelease({ tag_name: 'v6.32' }, '6.32.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.33' }, '6.32.0').version, '6.33');
assert.equal(availableRelease({ tag_name: 'v6.33' }, '6.33.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.34' }, '6.33.0').version, '6.34');
assert.equal(availableRelease({ tag_name: 'v6.34' }, '6.34.0'), null);
assert.equal(availableRelease({ tag_name: 'v6.38' }, '6.37.0').version, '6.38');
assert.equal(availableRelease({ tag_name: 'v6.38' }, '6.38.0'), null);
