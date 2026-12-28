'use strict';

// Development-only boundary lint, not a runtime sandbox or a proof of business rules.
// esbuild parses JS/JSX/TS/TSX, removes comments/types, normalizes escapes and marks
// *free* globals (shadowed local names remain legal). The small token walker below
// inspects that normalized program; it never evaluates application code.
const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');
const { createHash } = require('node:crypto');
const esbuild = require('esbuild');

const RULES_VERSION = 1;
const CODE_EXTENSIONS = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts'];
const NODE_GLOBALS = new Set(['process', 'Buffer', '__dirname', '__filename', 'global', 'electron', 'ipcRenderer', 'require']);
const ROOT_GLOBALS = new Set(['window', 'globalThis', 'self']);
const DOM_GLOBALS = new Set([
  ...ROOT_GLOBALS, 'document', 'navigator', 'location', 'localStorage', 'sessionStorage',
  'indexedDB', 'caches', 'screen', 'history', 'HTMLElement', 'Element', 'Node', 'Event',
  'CustomEvent', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'DOMParser',
  'XMLSerializer', 'Image', 'Audio', 'FileReader', 'File', 'Blob', 'Worker', 'SharedWorker',
  'WebSocket', 'XMLHttpRequest', 'fetch', 'requestAnimationFrame', 'cancelAnimationFrame',
  'matchMedia', 'CSS', 'customElements',
]);
const MARKER = '__platform_boundary_global_';
const GLOBALS = new Set([...NODE_GLOBALS, ...DOM_GLOBALS, 'require', 'eval', 'Function']);
const DEFINES = Object.fromEntries([...GLOBALS].map(name => [name, `${MARKER}${name}__`]));
const BUILTINS = new Set(builtinModules.map(name => name.replace(/^node:/, '')));
const slash = value => value.replace(/\\/g, '/');
const sorted = values => [...new Set(values)].sort();
const isCode = file => CODE_EXTENSIONS.includes(path.extname(file).toLowerCase()) && !/\.d\.[cm]?ts$/i.test(file);
const isTest = file => file === 'src/components/check-ui-state.cjs' || /(^|\/)(__tests__|node_modules)(\/|$)/.test(file) || /\.(test|spec)\.[^/]+$/i.test(file);
const isExcluded = file => isTest(file) || /^src\/native(?:\/|$)/.test(file) || file === 'src/store.js';
const isElectron = file => /^src\/platform\/electron\//.test(file);
const isCore = file => /^src\/core\//.test(file);
const isPlatform = file => /^src\/platform(?:\/|\.)/.test(file);
// These names are contracts, not implementations. They are still scanned normally.
const isContract = file => /^src\/platform\/(contracts?|types|interfaces)(?:\/|\.)/.test(file);
const isImplementation = file => isPlatform(file) && !isContract(file);
// Git checkouts on Windows may use CRLF. Normalize only line endings; all other
// source edits (including comments/whitespace) invalidate a legacy exemption.
const digest = source => createHash('sha256').update(source.toString('utf8').replace(/\r\n/g, '\n'), 'utf8').digest('hex');

function decodeString(raw) {
  return raw.slice(1, -1).replace(/\\(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2})|\r?\n|([^]))/gi,
    (_match, point, unicode, hex, char) => {
      if (point || unicode || hex) return String.fromCodePoint(parseInt(point || unicode || hex, 16));
      if (char === undefined) return '';
      return ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0' })[char] ?? char;
    });
}

// Tokenize parsed/pretty-printed esbuild output, not raw source. Template literals
// are lowered to strings/concat first; regex and string contents are not code.
function tokenize(code) {
  const tokens = [];
  let i = 0;
  let regexAllowed = true;
  const parens = [];
  const braces = [];
  while (i < code.length) {
    const c = code[i];
    if (/\s/.test(c)) { i++; continue; }
    if (code.startsWith('//', i)) { i = code.indexOf('\n', i + 2); if (i < 0) break; continue; }
    if (code.startsWith('/*', i)) {
      const end = code.indexOf('*/', i + 2);
      if (end < 0) throw new Error('Unterminated normalized comment');
      i = end + 2; continue;
    }
    const start = i;
    let type = 'punct';
    let value;
    if (c === '"' || c === "'") {
      const quote = c;
      i++;
      while (i < code.length) {
        if (code[i] === '\\') i += 2;
        else if (code[i++] === quote) break;
      }
      type = 'string'; value = decodeString(code.slice(start, i)); regexAllowed = false;
    } else if (/[\w$]/.test(c) && !/\d/.test(c) || c.charCodeAt(0) > 127) {
      i++;
      while (i < code.length && (/[\w$]/.test(code[i]) || code.charCodeAt(i) > 127)) i++;
      type = 'id'; value = code.slice(start, i);
      regexAllowed = /^(return|throw|case|delete|void|typeof|new|in|of|yield|await|instanceof|else|do)$/.test(value);
    } else if (/\d/.test(c)) {
      i++;
      while (i < code.length && /[\w.]/.test(code[i])) i++;
      type = 'number'; value = code.slice(start, i); regexAllowed = false;
    } else if (c === '/' && regexAllowed && code[i + 1] !== '=') {
      i++;
      let inClass = false;
      let ended = false;
      while (i < code.length && code[i] !== '\n') {
        if (code[i] === '\\') { i += 2; continue; }
        if (code[i] === '[') inClass = true;
        if (code[i] === ']') inClass = false;
        if (code[i++] === '/' && !inClass) { ended = true; break; }
      }
      if (!ended) throw new Error('Cannot safely tokenize normalized regular expression');
      while (/[a-z]/i.test(code[i] || '') && i < code.length) i++;
      type = 'regex'; value = '<regexp>'; regexAllowed = false;
    } else {
      value = ['?.', '=>', '===', '!==', '...', '==', '!=', '&&', '||', '??', '++', '--', '**', '+=', '-=', '/=', '*=', '<=', '>=']
        .find(punct => code.startsWith(punct, i)) || c;
      i += value.length;
      const previous = tokens.at(-1)?.value;
      if (value === '(') {
        parens.push(/^(if|while|for|with|switch|catch)$/.test(previous || '') ? 'control' : 'expression');
        regexAllowed = true;
      } else if (value === ')') regexAllowed = parens.pop() === 'control';
      else if (value === '{') {
        const object = /^(=|\(|\[|,|:|return|yield)$/.test(previous || '');
        braces.push(object ? 'object' : 'block'); regexAllowed = true;
      } else if (value === '}') regexAllowed = braces.pop() !== 'object';
      else regexAllowed = ![']', '++', '--', '.', '?.'].includes(value);
    }
    tokens.push({ type, value, offset: start });
  }
  return tokens;
}

function pairsFor(tokens) {
  const pairs = new Map();
  const stack = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'punct') continue;
    const value = tokens[i].value;
    if (['(', '[', '{'].includes(value)) stack.push(i);
    else if ([')', ']', '}'].includes(value)) {
      const start = stack.pop();
      if (start === undefined || tokens[start].value !== ({ ')': '(', ']': '[', '}': '{' })[value]) throw new Error(`Unbalanced normalized tokens near ${tokens[i].offset}: ${tokens.slice(Math.max(0, i - 4), i + 2).map(t => t.value).join(' ')}`);
      pairs.set(start, i); pairs.set(i, start);
    }
  }
  if (stack.length) throw new Error('Unbalanced normalized tokens');
  return pairs;
}

function memberAt(tokens, pairs, index) {
  let i = index;
  if (tokens[i]?.value === '?.') {
    if (tokens[i + 1]?.value !== '[') return tokens[i + 1]?.type === 'id' ? { key: tokens[i + 1].value, end: i + 2 } : null;
    i++;
  } else if (tokens[i]?.value === '.') {
    return tokens[i + 1]?.type === 'id' ? { key: tokens[i + 1].value, end: i + 2 } : null;
  }
  if (tokens[i]?.value !== '[') return null;
  const close = pairs.get(i);
  return close === i + 2 && tokens[i + 1].type === 'string'
    ? { key: tokens[i + 1].value, end: close + 1 }
    : { key: null, end: close + 1 };
}

function rootAt(tokens, pairs, aliases, index) {
  let root = aliases.get(tokens[index]?.value);
  let end = index + 1;
  if (!root && tokens[index]?.type === 'punct' && tokens[index]?.value === '(') {
    const inner = rootAt(tokens, pairs, aliases, index + 1);
    if (inner && inner.end === pairs.get(index)) { root = inner.root; end = inner.end + 1; }
  }
  if (!root) return null;
  let member;
  while ((member = memberAt(tokens, pairs, end)) && ROOT_GLOBALS.has(member.key)) end = member.end;
  return { root, end };
}

const forbiddenMember = key => key === 'electronAPI' || key === 'electron' || key === 'ipcRenderer' || key === 'require' || /^hongguo/i.test(key);
const builtinImport = specifier => specifier.startsWith('node:') || BUILTINS.has(specifier) || BUILTINS.has(specifier.split('/')[0]);
const electronImport = specifier => /^(electron(?:$|\/|-)|@electron\/)/.test(specifier);

function analyzeSource(source, file) {
  const violations = new Set();
  const coreViolations = new Set();
  const imports = new Set();
  let tokens;
  let pairs;
  try {
    const ext = path.extname(file).toLowerCase();
    const loader = ext === '.jsx' ? 'jsx' : ext === '.tsx' ? 'tsx' : ['.ts', '.mts', '.cts'].includes(ext) ? 'ts' : 'js';
    const result = esbuild.transformSync(source, {
      sourcefile: file, loader, format: 'esm', target: 'esnext', treeShaking: false,
      minify: false, legalComments: 'none', supported: { 'template-literal': false },
      tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } }, define: DEFINES,
    });
    tokens = tokenize(result.code); pairs = pairsFor(tokens);
  } catch (error) {
    return { violations: ['parse-or-analysis-error'], coreViolations: [], imports: [], error: error.errors?.[0]?.text || error.message };
  }
  // esbuild erases `import type` / `export type` before we walk imports, so pull
  // their specifiers from source lines separately: type-only dependencies on a
  // platform implementation still become runtime dependencies on the API shape.
  const typeImports = new Set();
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
    const match = /^(?:import|export)\s+type\b[\s\S]*?\bfrom\s*(['"])([^'"]+)\1/.exec(trimmed);
    if (match) typeImports.add(match[2]);
  }
  const aliases = new Map([...ROOT_GLOBALS].map(name => [DEFINES[name], name]));
  // Simple variable/assignment aliases, parenthesized aliases and global-root
  // destructuring are followed to a fixed point. This is intentionally not an
  // interpreter: unknown global keys fail closed; higher-order/reflection flows
  // are outside this lint's guarantees and need code review/runtime tests.
  for (let pass = 0; pass <= tokens.length; pass++) {
    let changed = false;
    for (let i = 1; i < tokens.length; i++) {
      if (tokens[i].value !== '=') continue;
      const rhs = rootAt(tokens, pairs, aliases, i + 1);
      if (!rhs || ![',', ';', ')', '}', undefined].includes(tokens[rhs.end]?.value)) continue;
      const lhs = tokens[i - 1];
      if (lhs.type === 'id' && !['.', '?.'].includes(tokens[i - 2]?.value)) {
        if (!aliases.has(lhs.value)) { aliases.set(lhs.value, rhs.root); changed = true; }
      } else if (lhs.value === '}') {
        const open = pairs.get(i - 1);
        let cursor = open + 1;
        while (cursor < i - 1) {
          const token = tokens[cursor];
          if (token.value === ',') { cursor++; continue; }
          if (token.value === '...') { violations.add(`global-destructure-rest:${rhs.root}`); break; }
          let key;
          if (token.value === '[') {
            const close = pairs.get(cursor);
            key = close === cursor + 2 && tokens[cursor + 1].type === 'string' ? tokens[cursor + 1].value : null;
            cursor = close + 1;
          } else { key = token.value; cursor++; }
          let binding = key;
          if (tokens[cursor]?.value === ':') binding = tokens[++cursor]?.value, cursor++;
          if (key === null) violations.add(`dynamic-global-access:${rhs.root}`);
          else if (forbiddenMember(key)) violations.add(`bridge-access:${rhs.root}.${key}`);
          else if (NODE_GLOBALS.has(key)) violations.add(`node-global:${key}`);
          if (binding === '{' || binding === '[') violations.add(`nested-global-destructure:${rhs.root}`);
          if (ROOT_GLOBALS.has(key) && binding && !aliases.has(binding)) { aliases.set(binding, rhs.root); changed = true; }
          while (cursor < i - 1 && tokens[cursor].value !== ',') {
            if (['{', '[', '('].includes(tokens[cursor].value)) cursor = pairs.get(cursor) + 1;
            else cursor++;
          }
        }
      }
    }
    if (!changed) break;
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== 'id' && token.value !== '(') continue;
    if (token.type === 'id' && token.value.startsWith(MARKER) && token.value.endsWith('__') && !['.', '?.'].includes(tokens[i - 1]?.value)) {
      const name = token.value.slice(MARKER.length, -2);
      // A marker in an object key is not a global read.
      if (tokens[i + 1]?.value !== ':') {
        if (NODE_GLOBALS.has(name)) violations.add(`node-global:${name}`);
        if (DOM_GLOBALS.has(name)) coreViolations.add(`core-browser-global:${name}`);
        if (name === 'eval' || name === 'Function') violations.add(`dynamic-code:${name}`);
      }
    }
    if (!['.', '?.'].includes(tokens[i - 1]?.value)) {
      const root = rootAt(tokens, pairs, aliases, i);
      if (root) {
        const member = memberAt(tokens, pairs, root.end);
        if (member?.key === null) violations.add(`dynamic-global-access:${root.root}`);
        else if (member && forbiddenMember(member.key)) violations.add(`bridge-access:${root.root}.${member.key}`);
        else if (member && NODE_GLOBALS.has(member.key)) violations.add(`node-global:${member.key}`);
        else if (member && ['eval', 'Function'].includes(member.key)) violations.add(`dynamic-code:${member.key}`);
      }
    }
    let specifier;
    if (token.value === 'import' && tokens[i + 1]?.value === '.') continue; // import.meta is a browser/Vite feature.
    if (token.value === 'import' && tokens[i + 1]?.value === '(' || token.value === DEFINES.require) {
      if (tokens[i + 1]?.value === '(' && tokens[i + 2]?.type === 'string' && [')', ','].includes(tokens[i + 3]?.value)) specifier = tokens[i + 2].value;
      else violations.add(token.value === 'import' ? 'nonstatic-import' : 'nonstatic-require');
    } else if ((token.value === 'import' || token.value === 'export') && !['.', '?.'].includes(tokens[i - 1]?.value)) {
      if (token.value === 'import' && tokens[i + 1]?.type === 'string') specifier = tokens[i + 1].value;
      else {
        for (let j = i + 1; j < tokens.length && tokens[j].value !== ';'; j++) {
          if (tokens[j].value === 'from' && tokens[j + 1]?.type === 'string') { specifier = tokens[j + 1].value; break; }
        }
      }
    }
    if (specifier !== undefined) {
      imports.add(specifier);
      if (builtinImport(specifier)) violations.add(`node-import:${specifier}`);
      if (electronImport(specifier)) violations.add(`electron-import:${specifier}`);
    }
  }
  for (const specifier of typeImports) {
    imports.add(specifier);
    if (builtinImport(specifier)) violations.add(`node-import:${specifier}`);
    if (electronImport(specifier)) violations.add(`electron-import:${specifier}`);
  }
  return { violations: sorted(violations), coreViolations: sorted(coreViolations), imports: sorted(imports) };
}

function resolveLocal(root, from, specifier) {
  // Match the current Vite relative imports; also support conventional src aliases
  // without silently classifying an unresolved alias as an external package.
  const clean = specifier.split(/[?#]/)[0];
  let candidate;
  if (clean.startsWith('.')) candidate = path.resolve(root, path.dirname(from), clean);
  else if (clean.startsWith('@/') || clean.startsWith('~/')) candidate = path.resolve(root, 'src', clean.slice(2));
  else if (clean.startsWith('/src/')) candidate = path.resolve(root, clean.slice(1));
  else if (clean.startsWith('src/')) candidate = path.resolve(root, clean);
  else if (path.isAbsolute(clean)) candidate = path.resolve(clean);
  else return null; // Package internals are the package/bundler's responsibility.
  const relative = slash(path.relative(root, candidate));
  if (relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) return { error: 'outside-project-import' };
  const candidates = [candidate, ...CODE_EXTENSIONS.map(ext => candidate + ext), ...CODE_EXTENSIONS.map(ext => path.join(candidate, `index${ext}`))];
  for (const file of candidates) {
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return { file: slash(path.relative(root, file)), code: isCode(file) };
  }
  return { error: 'unresolved-local-import' };
}

function scanProject(root) {
  root = path.resolve(root);
  const files = new Map();
  const seeds = [];
  const walk = directory => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const absolute = path.join(directory, entry.name);
      const file = slash(path.relative(root, absolute));
      if (isExcluded(file)) continue;
      if (entry.isSymbolicLink()) { if (isCode(file)) seeds.push(file); continue; }
      if (entry.isDirectory()) walk(absolute);
      else if (entry.isFile() && isCode(file)) seeds.push(file);
    }
  };
  walk(path.join(root, 'src'));
  const load = file => {
    if (files.has(file)) return;
    const absolute = path.join(root, file);
    if (fs.lstatSync(absolute).isSymbolicLink()) {
      files.set(file, { sha256: null, direct: ['symlink-source-not-supported'], core: [], dependencies: [] }); return;
    }
    const source = fs.readFileSync(absolute);
    const analysis = analyzeSource(source.toString('utf8'), file);
    const record = {
      sha256: digest(source), direct: isElectron(file) ? analysis.violations.filter(value => !/^(bridge-access|node-global|node-import|electron-import):/.test(value)) : analysis.violations,
      core: analysis.coreViolations, dependencies: [], error: analysis.error,
    };
    // Parsing failures are never trusted, including at a platform adapter boundary.
    if (analysis.error && isElectron(file)) record.direct.push('parse-or-analysis-error');
    files.set(file, record);
    for (const specifier of analysis.imports) {
      const result = resolveLocal(root, file, specifier);
      if (!result) continue;
      if (result.error) { record.direct.push(`${result.error}:${specifier}`); continue; }
      if (isExcluded(result.file)) {
        record.direct.push(`excluded-runtime-import:${result.file}`); continue;
      }
      if (!result.code) continue; // CSS/images/JSON do not execute JavaScript here.
      record.dependencies.push(result.file);
      load(result.file);
    }
    record.direct = sorted(record.direct);
    record.dependencies = sorted(record.dependencies);
  };
  seeds.sort().forEach(load);
  const results = {};
  for (const [file, record] of [...files].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const violations = new Set(record.direct);
    const visited = new Set();
    const visit = target => {
      if (visited.has(target)) return;
      visited.add(target);
      const dependency = files.get(target);
      if (!dependency) return;
      if (target !== file && isImplementation(target)) {
        if (file !== 'src/main.jsx' && !isElectron(file)) violations.add(`platform-implementation-dependency:${target}`);
        // Explicit adapter boundary: implementation globals do not taint its users;
        // the import itself is forbidden everywhere except the composition root.
        return;
      }
      if (target !== file) for (const violation of dependency.direct) violations.add(`dependency:${target}:${violation}`);
      if (isCore(file)) for (const violation of dependency.core) violations.add(target === file ? violation : `dependency:${target}:${violation}`);
      for (const next of dependency.dependencies) visit(next);
    };
    visit(file);
    results[file] = { sha256: record.sha256, violations: sorted(violations), ...(record.error ? { error: record.error } : {}) };
  }
  return results;
}

function makeBaseline(results) {
  return {
    version: 1,
    rulesVersion: RULES_VERSION,
    policy: 'Frozen legacy debt only: exact file path + SHA256(UTF-8 source with CRLF normalized to LF) + canonical violations. No automatic refresh; changed/new files must have zero violations.',
    files: Object.fromEntries(Object.entries(results).filter(([, record]) => record.violations.length)
      .map(([file, record]) => [file, { sha256: record.sha256, violations: record.violations }])),
  };
}

function evaluateBaseline(results, baseline) {
  const errors = [];
  const acceptedLegacy = [];
  if (!baseline || baseline.version !== 1 || baseline.rulesVersion !== RULES_VERSION || !baseline.files || typeof baseline.files !== 'object' || Array.isArray(baseline.files)) {
    return { errors: ['Invalid/missing boundary baseline or incompatible rulesVersion'], acceptedLegacy };
  }
  for (const [file, record] of Object.entries(results)) {
    if (!record.violations.length) continue;
    const old = Object.hasOwn(baseline.files, file) ? baseline.files[file] : null;
    const noNewSignatures = old && Array.isArray(old.violations) && record.violations.every(value => old.violations.includes(value));
    const frozen = old && /^[a-f\d]{64}$/.test(old.sha256) && old.sha256 === record.sha256 && noNewSignatures;
    if (frozen && !record.error) acceptedLegacy.push(file);
    else {
      const reason = !old ? 'new/unbaselined file' : old.sha256 !== record.sha256 ? 'legacy source changed: migrate to zero violations' : 'violation list changed';
      errors.push(`${file}: ${reason}\n  ${record.violations.join('\n  ')}${record.error ? `\n  ${record.error}` : ''}`);
    }
  }
  return { errors, acceptedLegacy };
}

module.exports = { RULES_VERSION, analyzeSource, scanProject, makeBaseline, evaluateBaseline };
