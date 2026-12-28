// Guards the unified route registry: every page lives in one ROUTES table inside App.jsx,
// App no longer switches on page ids, sidebar tabs derive from the registry, and the
// detail page stays reachable from Home.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');
// Git checks out CRLF on Windows; source-format assertions must not depend on host EOLs.
const normalizeNewlines = source => source.replace(/\r\n?/g, '\n');
const app = normalizeNewlines(appSource);
const home = normalizeNewlines(fs.readFileSync(path.join(root, 'src/components/Home.jsx'), 'utf8'));

assert.equal(fs.existsSync(path.join(root, 'src/routes.jsx')), false, 'route table stays inline in App.jsx so existing component-import test stubs keep working');

const routesStart = app.indexOf('const ROUTES = [');
const groupsStart = app.indexOf('const GROUPS = [');
const toolStart = app.indexOf('const TOOL_SECTION =');
assert(routesStart >= 0 && groupsStart > routesStart && toolStart > groupsStart, 'route registry sections are present');
const routeSection = app.slice(routesStart, groupsStart);
const groupSection = app.slice(groupsStart, toolStart);

const groupIds = [...groupSection.matchAll(/^\s{2}\{ id: '([\w-]+)',/gm)].map(match => match[1]);
const routePattern = /^ {2}\{ id: '([\w-]+)', label: '([^']+)', labelKey: '([^']+)', icon: (\w+), group: '([\w-]+)'(, hidden: true)?,(?:\n {4})? ?render:/gm;
const parseEntries = source => [...normalizeNewlines(source).matchAll(routePattern)];
const entries = parseEntries(routeSection);
const routeIds = entries.map(match => match[1]);
// Regression for v6.54's Windows candidate: all routes must survive both checkout styles.
for (const fixture of [routeSection, routeSection.replace(/\n/g, '\r\n')]) {
  assert.deepEqual(parseEntries(fixture).map(match => match[1]), routeIds, 'LF and CRLF route metadata parse identically');
}
assert.equal(routeIds.length, 12, 'every route is declared with one uniform metadata line followed by its renderer');
assert.deepEqual(routeIds, ['home', 'browse', 'feed', 'detail', 'download', 'player', 'history', 'calendar', 'manager', 'account', 'settings', 'announcements'], 'route registry keeps every existing page id and adds detail');
assert.deepEqual(groupIds, ['home', 'discover', 'download', 'player', 'activity', 'manager', 'account', 'settings'], 'navigation groups stay in order');
for (const [, id, , , icon, group] of entries) {
  assert.ok(groupIds.includes(group), `route ${id} belongs to a known group`);
  assert.ok(icon && icon.length > 1, `route ${id} declares an icon`);
}
assert.equal(entries.filter(match => match[6]).length, 1, 'only the detail route is hidden from tabs');
assert.equal(entries.find(match => match[1] === 'detail')?.[6], ', hidden: true', 'detail page is contextual and not a permanent tab');
assert.ok(/\{ id: 'manager'[^\n]+\n\s*\{ id: 'account', label: '登录账号'/.test(routeSection), 'account follows download management in the registry');
assert.ok(/id: 'settings'[\s\S]*?id: 'announcements'/.test(routeSection), 'settings precedes announcements so the 设置 group opens on 设置');

assert.equal(/\bswitch\s*\(\s*id\s*\)/.test(app), false, 'App.jsx must not switch on page ids');
assert.ok(app.includes('renderRoute(id, {'), 'App.jsx delegates page rendering to the registry');
assert.ok(app.includes('const currentGroup = getGroupForPage(page);'), 'group derives from the registry');
assert.ok(app.includes('const currentTabs = getTabsForGroup(currentGroup);'), 'tabs derive from the registry');
assert.ok(app.includes('const MENU = visibleRoutes.map('), 'command palette menu derives from visible routes');
assert.ok(/const navigate = \(nextPage, params\)/.test(app) && /nextPage === 'detail'/.test(app), 'navigation accepts detail params');
assert.ok(home.includes("onNavigate?.('detail', { seriesId: row.series_id })"), 'Home offers a real detail entry from watch history');
// 路由表必须位于 ToolbarMore 之前：toolbar-more 测试按「function ToolbarMore(」到「const MENU =」切片自包含。
assert.ok(routesStart < app.indexOf('function ToolbarMore('), 'route registry stays outside the isolated ToolbarMore slice');

console.log(`PASS route registry: ${routeIds.length} routes across ${groupIds.length} groups, detail page wired from Home`);
