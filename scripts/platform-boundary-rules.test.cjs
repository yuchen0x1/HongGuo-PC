'use strict';

// Imported by check-platform-boundaries.cjs so npm test cannot omit these tests.
// Fixtures are static legal source only; never execute application/fixture code.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { analyzeSource, scanProject, makeBaseline, evaluateBaseline } = require('./platform-boundary-rules.cjs');

function runTests() {
  let count = 0;
  const test = (name, body) => {
    try { body(); count++; }
    catch (error) { error.message = `${name}: ${error.message}`; throw error; }
  };
  const findings = (source, file = 'src/components/Example.tsx') => analyzeSource(source, file);
  const has = (source, expected) => {
    const result = findings(source);
    assert.equal(result.error, undefined, result.error);
    assert.ok(result.violations.some(value => value.includes(expected)), `${source}: missing ${expected}; got ${result.violations}`);
  };
  const clean = source => {
    const result = findings(source);
    assert.equal(result.error, undefined, result.error);
    assert.deepEqual(result.violations, []);
  };
  const fixture = files => {
    const parent = path.resolve(__dirname, '../.local/analysis');
    fs.mkdirSync(parent, { recursive: true });
    const root = fs.mkdtempSync(path.join(parent, 'platform-boundary-'));
    for (const [file, source] of Object.entries(files)) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, source);
    }
    return root;
  };
  const scan = files => scanProject(fixture(files));
  const list = (files, file) => scan(files)[file].violations;

  test('literal/computed/escaped/optional bridge reads', () => {
    for (const source of [
      'window.electronAPI.send()', 'window["electronAPI"].send()', 'window?.["electronAPI"]?.send()',
      'globalThis["hongguoAPI"]?.send()', 'self["require"]("electron")',
      'window["elec" + "tronAPI"].send()', 'window["\\u0065lectronAPI"].send()',
      '(window)?.["electronAPI"]?.send()', 'globalThis.window.electronAPI.send()',
    ]) has(source, 'bridge-access:');
  });
  test('simple aliases, assignment aliases and destructured bridges', () => {
    for (const source of [
      'const w=window; const x=w; x["electronAPI"].send()',
      'let w; w=self; w?.hongguoBridge.send()',
      'const {electronAPI:api}=window; api.send()',
      'const {["electronAPI"]:api}=globalThis; api.send()',
      'const {window:w}=globalThis; w.electronAPI.send()',
      'const w=(window); const {hongguoDesktop:api}=w; api.send()',
    ]) has(source, 'bridge-access:');
    has('const {...w}=window; w.electronAPI.send()', 'global-destructure-rest:');
  });
  test('unknown global keys fail closed', () => {
    has('window[key].send()', 'dynamic-global-access:');
    has('const { [key]: api } = self', 'dynamic-global-access:');
    has('const w=window; w?.[key]', 'dynamic-global-access:');
  });
  test('all Node import syntaxes and package subpaths', () => {
    for (const source of [
      'import fs from "node:fs"', 'import "fs/promises"', 'export * from "node:path"',
      'const p=import("node:os")', 'const fs=require("fs")', 'import { Buffer } from "buffer"',
      'const fs=import(`node:fs`)',
    ]) has(source, 'node-import:');
    has('import electron from "electron"', 'electron-import:');
    has('import updater from "electron-updater"', 'electron-import:');
  });
  test('Node globals, property globals and dynamic code are rejected', () => {
    for (const source of ['process.env.X', 'Buffer.from("a")', '__dirname', '__filename', 'ipcRenderer.send("x")', 'const p=globalThis.process', 'const {Buffer:B}=window']) has(source, 'node-global:');
    has('eval(source)', 'dynamic-code:eval');
    has('new Function(source)', 'dynamic-code:Function');
    has('globalThis.Function(source)', 'dynamic-code:Function');
  });
  test('non-static imports and requires fail closed, including aliases', () => {
    has('import(name)', 'nonstatic-import');
    has('import(`./${name}.js`)', 'nonstatic-import');
    has('require(name)', 'nonstatic-require');
    has('const r=require; r("./helper")', 'nonstatic-require');
    has('require.resolve("fs")', 'nonstatic-require');
  });
  test('comments, strings, regexes, JSX text, object keys are not code', () => {
    clean('// window.electronAPI; process; require("fs")\n/* Buffer */ export const x="window.electronAPI process Buffer";');
    clean('const x=/window[.]electronAPI|process|Buffer|require\\("fs"\\)/.test("nothing");');
    clean('if (ready) /process|Buffer/.test(text); while (ready) /window.electronAPI/.test(text);');
    clean('const x=<div>window.electronAPI process Buffer require("fs")</div>;');
    clean('const x={ process: 1, Buffer: "fs", electronAPI: false }; const y=x.process;');
    clean('const x=8 / 2 / 2; const y="}"; const z="(";');
  });
  test('shadowed globals, ordinary browser DOM and app object members remain valid', () => {
    clean('function f(window, process, Buffer, require) { window.electronAPI(); process.x; Buffer.x; require("fs"); }');
    clean('const api={electronAPI:()=>1}; api.electronAPI(); const element=document.createElement("div"); window.addEventListener("resize",()=>{}); localStorage.getItem("theme");');
    clean('const x=import.meta.env.DEV; export const view=<section>{window.innerWidth}</section>;');
    clean('const window={electronAPI:()=>{}}; window.electronAPI();');
  });
  test('template substitutions remain code and parser errors fail closed', () => {
    has('const x=`hello ${window.electronAPI.name}`', 'bridge-access:');
    assert.deepEqual(findings('export const x = <broken').violations, ['parse-or-analysis-error']);
  });
  test('core forbids browser state/DOM even through pure-helper dependencies', () => {
    const result = scan({
      'src/core/model.ts': 'import { read } from "../helpers/read"; export const get=read',
      'src/helpers/read.ts': 'export const read=()=>localStorage.getItem("theme")',
      'src/services/ports.ts': 'export interface Port { read(): string }',
    });
    assert.ok(result['src/core/model.ts'].violations.includes('dependency:src/helpers/read.ts:core-browser-global:localStorage'));
    assert.deepEqual(result['src/services/ports.ts'].violations, []);
    for (const name of ['window', 'globalThis', 'self', 'document', 'navigator', 'localStorage', 'sessionStorage', 'fetch', 'HTMLElement']) {
      assert.ok(findings(`export const x=${name}`, 'src/core/model.ts').coreViolations.includes(`core-browser-global:${name}`));
    }
  });
  test('all renderer folders, entries, helpers and disconnected new pages are seeds', () => {
    const files = Object.fromEntries(['src/components/A.jsx', 'src/ui/U.tsx', 'src/pages/P.jsx', 'src/helpers/h.js', 'src/renderer/h.mjs', 'src/App.jsx', 'src/main.jsx', 'src/core/x.ts', 'src/services/x.ts']
      .map(file => [file, 'export const x=window.electronAPI']));
    const result = scan(files);
    for (const file of Object.keys(files)) assert.ok(result[file].violations.includes('bridge-access:window.electronAPI'), file);
  });
  test('static dependencies, re-exports, dynamic literals and cycles are traversed', () => {
    const result = scan({
      'src/components/Page.jsx': 'import {x} from "../helpers/barrel"; export const p=x',
      'src/helpers/barrel.ts': 'export * from "./leaf"; export const lazy=()=>import("./leaf")',
      'src/helpers/leaf.ts': 'import "./barrel"; export const x=window.electronAPI',
    });
    assert.ok(result['src/components/Page.jsx'].violations.includes('dependency:src/helpers/leaf.ts:bridge-access:window.electronAPI'));
  });
  test('imports outside src are followed without git, shell or a repository', () => {
    const result = scan({
      'src/ui/Page.jsx': 'export {x} from "../../shared/value"',
      'shared/value.ts': 'export const x=process.env.TEST',
    });
    assert.ok(result['src/ui/Page.jsx'].violations.includes('dependency:shared/value.ts:node-global:process'));
  });
  test('conventional aliases resolve and unresolved locals fail closed', () => {
    const result = scan({
      'src/ui/Page.jsx': 'import "@/helpers/x"; import "../missing"',
      'src/helpers/x.ts': 'export const x=Buffer.from("x")',
    });
    assert.ok(result['src/ui/Page.jsx'].violations.includes('dependency:src/helpers/x.ts:node-global:Buffer'));
    assert.ok(result['src/ui/Page.jsx'].violations.includes('unresolved-local-import:../missing'));
  });
  test('core/services/components cannot hide platform imports behind barrels', () => {
    const result = scan({
      'src/core/model.ts': 'export {x} from "../helpers/barrel"',
      'src/services/service.ts': 'import {x} from "../helpers/barrel"; export {x}',
      'src/components/Page.jsx': 'import {x} from "../helpers/barrel"; export {x}',
      'src/helpers/barrel.ts': 'export * from "../platform/electron/adapter"',
      'src/platform/electron/adapter.ts': 'export const x=window.electronAPI',
    });
    for (const file of ['src/core/model.ts', 'src/services/service.ts', 'src/components/Page.jsx']) assert.ok(result[file].violations.includes('platform-implementation-dependency:src/platform/electron/adapter.ts'), file);
    assert.deepEqual(result['src/platform/electron/adapter.ts'].violations, []);
  });
  test('type-only imports cannot reach platform implementations or Node modules', () => {
    const result = scan({
      'src/services/service.ts': 'import type { Bridge } from "../platform/electron/adapter"; export type B = Bridge',
      'src/core/model.ts': 'import type { X } from "../platform/web/adapter"; export type Y = X',
      'src/helpers/types.ts': 'import type { Stats } from "node:fs"; export type S = Stats',
      'src/services/ports.ts': 'export type { Port } from "../platform/contracts/port"',
      'src/platform/electron/adapter.ts': 'export type Bridge = { send(): void }',
      'src/platform/web/adapter.ts': 'export type X = number',
      'src/platform/contracts/port.ts': 'export interface Port { read(): string }',
    });
    assert.ok(result['src/services/service.ts'].violations.includes('platform-implementation-dependency:src/platform/electron/adapter.ts'));
    assert.ok(result['src/core/model.ts'].violations.includes('platform-implementation-dependency:src/platform/web/adapter.ts'));
    assert.ok(result['src/helpers/types.ts'].violations.includes('node-import:node:fs'));
    assert.deepEqual(result['src/services/ports.ts'].violations, []);
  });
  test('composition root can select adapters but not call bridges or privilege App', () => {
    const good = scan({
      'src/main.jsx': 'import {x} from "./platform/electron/adapter"; export const services={x}',
      'src/platform/electron/adapter.ts': 'export const x=window.electronAPI',
    });
    assert.deepEqual(good['src/main.jsx'].violations, []);
    const bad = scan({
      'src/main.jsx': 'import "./App"; window.electronAPI.send()',
      'src/App.jsx': 'import "./platform/web/adapter";',
      'src/platform/web/adapter.ts': 'export const x=1',
    });
    assert.ok(bad['src/main.jsx'].violations.includes('bridge-access:window.electronAPI'));
    assert.ok(bad['src/App.jsx'].violations.includes('platform-implementation-dependency:src/platform/web/adapter.ts'));
  });
  test('contracts stay portable and non-Electron platform implementations cannot bridge', () => {
    const result = scan({
      'src/services/ports.ts': 'export type {Port} from "../platform/contracts/port"',
      'src/platform/contracts/port.ts': 'export interface Port { read(): string }',
      'src/platform/web/adapter.ts': 'export const x=window.electronAPI',
      'src/platform/index.ts': 'export const x=process.env.TEST',
    });
    assert.deepEqual(result['src/services/ports.ts'].violations, []);
    assert.ok(result['src/platform/web/adapter.ts'].violations.includes('bridge-access:window.electronAPI'));
    assert.ok(result['src/platform/index.ts'].violations.includes('node-global:process'));
  });
  test('tests/native/main-process store excluded but importing them fails', () => {
    const result = scan({
      'src/components/__tests__/x.js': 'not valid code !',
      'src/ui/x.test.ts': 'not valid code !',
      'src/native/main.js': 'not valid code !',
      'src/store.js': 'not valid code !',
      'src/components/check-ui-state.cjs': 'not valid code !',
      'src/ui/Page.jsx': 'import "../native/main"; import "../store"; import "./x.test"',
    });
    assert.deepEqual(Object.keys(result), ['src/ui/Page.jsx']);
    assert.equal(result['src/ui/Page.jsx'].violations.filter(value => value.startsWith('excluded-runtime-import:')).length, 3);
  });
  test('valid JS/JSX/TS/TSX browser code, assets and dependency injection pass', () => {
    const result = scan({
      'src/services/ports.ts': 'export interface Ports { read(): Promise<string> }',
      'src/core/model.ts': 'export const format=(x:number)=>String(x)',
      'src/ui/Page.tsx': 'import "./style.css"; import type {Ports} from "../services/ports"; import {format} from "../core/model"; export const Page=({ports}:{ports:Ports})=><button onClick={()=>ports.read()}>{format(1)}</button>',
      'src/ui/style.css': 'button { color: red }',
      'src/helpers/browser.js': 'export const id=()=>window.crypto.randomUUID(); export const ua=navigator.userAgent;',
    });
    assert.ok(Object.values(result).every(record => !record.violations.length));
  });
  test('legacy exact source and exact violations pass; edits and equal-count replacements fail', () => {
    const root = fixture({ 'src/ui/Legacy.jsx': 'export const x=window.electronAPI' });
    const initial = scanProject(root);
    const baseline = makeBaseline(initial);
    assert.deepEqual(evaluateBaseline(initial, baseline).errors, []);
    assert.deepEqual(evaluateBaseline(initial, baseline).acceptedLegacy, ['src/ui/Legacy.jsx']);
    fs.appendFileSync(path.join(root, 'src/ui/Legacy.jsx'), '\n// touched');
    assert.ok(evaluateBaseline(scanProject(root), baseline).errors[0].includes('legacy source changed'));
    fs.writeFileSync(path.join(root, 'src/ui/Legacy.jsx'), 'export const x=self.hongguoAPI');
    assert.ok(evaluateBaseline(scanProject(root), baseline).errors.length);
    fs.writeFileSync(path.join(root, 'src/ui/Legacy.jsx'), 'export const x=1');
    assert.deepEqual(evaluateBaseline(scanProject(root), baseline).errors, []);
  });
  test('new or renamed files cannot borrow an old baseline even with identical bytes', () => {
    const root = fixture({ 'src/ui/Legacy.jsx': 'export const x=window.electronAPI' });
    const baseline = makeBaseline(scanProject(root));
    fs.writeFileSync(path.join(root, 'src/ui/New.jsx'), 'export const x=window.electronAPI');
    assert.ok(evaluateBaseline(scanProject(root), baseline).errors.some(error => error.includes('src/ui/New.jsx: new/unbaselined file')));
  });
  test('violation signatures, not just counts, are frozen; incompatible baseline fails', () => {
    const result = scan({ 'src/ui/Page.jsx': 'export const x=window.electronAPI' });
    const baseline = makeBaseline(result);
    const tampered = structuredClone(result);
    tampered['src/ui/Page.jsx'].violations = ['bridge-access:self.hongguoAPI'];
    assert.ok(evaluateBaseline(tampered, baseline).errors[0].includes('violation list changed'));
    assert.ok(evaluateBaseline(result, {}).errors.length);
    assert.ok(evaluateBaseline(result, { ...baseline, rulesVersion: 999 }).errors.length);
  });
  test('CRLF and LF checkouts have identical frozen source hashes', () => {
    const root = fixture({ 'src/ui/Legacy.jsx': 'export const x=window.electronAPI;\nexport const y=1;\n' });
    const initial = scanProject(root);
    const baseline = makeBaseline(initial);
    fs.writeFileSync(path.join(root, 'src/ui/Legacy.jsx'), 'export const x=window.electronAPI;\r\nexport const y=1;\r\n');
    const windows = scanProject(root);
    assert.equal(windows['src/ui/Legacy.jsx'].sha256, initial['src/ui/Legacy.jsx'].sha256);
    assert.deepEqual(evaluateBaseline(windows, baseline).errors, []);
  });
  test('unchanged importers may lose debt signatures when a dependency migrates', () => {
    const root = fixture({
      'src/helpers/legacy.js': 'export const x=window.electronAPI',
      'src/ui/Page.jsx': 'import {x} from "../helpers/legacy"; export const y=window.electronAPI; export {x}',
    });
    const baseline = makeBaseline(scanProject(root));
    fs.writeFileSync(path.join(root, 'src/helpers/legacy.js'), 'export const x=1');
    assert.deepEqual(evaluateBaseline(scanProject(root), baseline).errors, []);
  });
  test('changing a pure importer to use frozen legacy debt is still rejected', () => {
    const root = fixture({ 'src/helpers/legacy.js': 'export const x=window.electronAPI', 'src/ui/Page.jsx': 'export const x=1' });
    const baseline = makeBaseline(scanProject(root));
    fs.writeFileSync(path.join(root, 'src/ui/Page.jsx'), 'export {x} from "../helpers/legacy"');
    assert.ok(evaluateBaseline(scanProject(root), baseline).errors.some(error => error.includes('src/ui/Page.jsx')));
  });
  return count;
}

if (require.main === module) console.log(`platform-boundary rules: ${runTests()} tests passed`);
module.exports = { runTests };
