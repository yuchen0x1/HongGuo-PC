import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { mount } = require('../../../scripts/check-player-resume.cjs');

async function setupDivider() {
  const storage = new Map();
  const ui = mount({ storage, props: { target: { seriesId: 'A', vidIndex: 1, ts: 1 } } });
  await ui.flush();
  const handle = ui.find(node => node.props?.role === 'separator');
  assert.ok(handle, 'resize separator is rendered');
  const width = () => ui.find(node => node.props?.className?.startsWith('player-viewing-layout'))?.props.style['--player-episode-width'];
  let releases = 0;
  const target = {
    setPointerCapture() {},
    releasePointerCapture() { releases++; },
  };
  return { ui, storage, handle, target, width, releases: () => releases };
}

test('divider drag stops cleanly on pointerup and persists width once', async () => {
  const { ui, storage, handle, target, width, releases } = await setupDivider();
  try {
    handle.props.onPointerDown({ pointerId: 7, pointerType: 'mouse', button: 0, clientX: 500, currentTarget: target, preventDefault() {} });
    ui.render();
    assert.equal(ui.bodyClasses.has('player-resizing'), true, 'body cursor lock is active during drag');
    handle.props.onPointerMove({ pointerId: 8, clientX: 100 });
    assert.equal(width(), '320px', 'moves from other pointers are ignored');
    handle.props.onPointerMove({ pointerId: 7, clientX: 460 });
    ui.render();
    assert.equal(width(), '360px');
    handle.props.onPointerUp({ pointerId: 7, currentTarget: target });
    ui.render();
    assert.equal(ui.bodyClasses.has('player-resizing'), false);
    assert.equal(storage.get('hongguo:player-episode-width'), '360');
    assert.equal(releases(), 1);
    assert.equal(ui.events.has('blur'), false, 'blur listener is removed after drag ends');
    handle.props.onPointerMove({ pointerId: 7, clientX: 300 });
    ui.render();
    assert.equal(width(), '360px', 'hover after pointerup no longer resizes');
  } finally { ui.unmount(); }
});

test('losing pointer capture without pointerup stops drag and prevents stuck hover resizing', async () => {
  const { ui, storage, handle, target, width, releases } = await setupDivider();
  try {
    handle.props.onPointerDown({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: 500, currentTarget: target, preventDefault() {} });
    handle.props.onPointerMove({ pointerId: 1, clientX: 440 });
    ui.render();
    assert.equal(width(), '380px');
    assert.equal(ui.bodyClasses.has('player-resizing'), true);

    // 浏览器未派发 pointerup，只派发 lostpointercapture。
    handle.props.onLostPointerCapture({ pointerId: 1, currentTarget: target });
    ui.render();
    assert.equal(ui.bodyClasses.has('player-resizing'), false, 'cursor lock released on lost capture');
    assert.equal(storage.get('hongguo:player-episode-width'), '380');
    handle.props.onPointerMove({ pointerId: 1, clientX: 200 });
    ui.render();
    assert.equal(width(), '380px', 'subsequent hover from mouse pointer 1 must not keep resizing');
    // 后续补发的 pointerup / 重复 lostpointercapture 安全无副作用。
    handle.props.onPointerUp({ pointerId: 1, currentTarget: target });
    assert.equal(releases(), 1);
  } finally { ui.unmount(); }
});

test('window blur during divider drag ends drag and releases cursor lock', async () => {
  const { ui, storage, handle, target, width } = await setupDivider();
  try {
    handle.props.onPointerDown({ pointerId: 3, pointerType: 'mouse', button: 0, clientX: 500, currentTarget: target, preventDefault() {} });
    handle.props.onPointerMove({ pointerId: 3, clientX: 430 });
    ui.render();
    assert.equal(ui.bodyClasses.has('player-resizing'), true);
    assert.equal(typeof ui.events.get('blur'), 'function', 'window blur fallback is registered while dragging');

    ui.document.defaultView.dispatchEvent({ type: 'blur' });
    ui.render();
    assert.equal(ui.bodyClasses.has('player-resizing'), false, 'cursor lock released on window blur');
    assert.equal(storage.get('hongguo:player-episode-width'), '390');
    handle.props.onPointerMove({ pointerId: 3, clientX: 100 });
    ui.render();
    assert.equal(width(), '390px');
  } finally { ui.unmount(); }
});
