// SPDX-License-Identifier: GPL-3.0-only
// Offline regression: a lower-resolution primary model must not hide a higher
// rendition available from later bundled App routes. Transport, signing and key
// derivation are replaced; media is synthetic.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const vid = '7100000000000901';
const duration = 61.5;
const contentKeyHex = '33'.repeat(16);
const urlFor = label => `https://v95-aw-reading-video.qznovelvod.com/quality-${label}.mp4`;

const row = (pixels, label) => ({ main_url: urlFor(label),
  encrypt_info: { encrypt: 1, spade_a: 'synthetic-spade' },
  video_meta: { codec_type: 'h264', definition: label, vwidth: pixels, vheight: pixels * 2 } });
const model = rows => ({ status: 10, message: 'success', video_id: 'synthetic-quality-asset',
  video_duration: duration, media_type: 'video', video_list: rows });
const only = pixels => model([row(pixels, `${pixels}p`)]);
const empty = () => ({ status: 200, headers: {}, data: '' });

const preloadResponse = value => ({ status: 200, headers: {},
  data: JSON.stringify({ code: 0, data: { '1004': { [vid]: { video_model: JSON.stringify(value) } } } }) });
const tabResponse = value => ({ status: 200, headers: {},
  data: JSON.stringify({ code: 0, data: { video_model_data: { [vid]: { video_model: JSON.stringify(value) } } } }) });
const singleVideoResponse = value => ({ status: 200, headers: {},
  data: JSON.stringify({ code: 0, data: { video_model: JSON.stringify(value) } }) });

function fixture(handlers) {
  const filename = require.resolve('./app-source');
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  const calls = [];
  const events = [];
  const clock = 1795616400000;
  vm.runInNewContext(`${fs.readFileSync(filename, 'utf8')}\n
    deriveContentKey = () => Buffer.from(__contentKeyHex, 'hex');
    decryptSpadeUrl = () => { throw new Error('preload models expose plain addresses'); };
  `, {
    module, Buffer, URL, URLSearchParams, AbortController, AbortSignal,
    process: { env: {} }, console, setTimeout, clearTimeout,
    __contentKeyHex: contentKeyHex,
    Date: class extends Date { static now() { return clock; } },
    require(name) {
      if (name === './playback-device') return {
        createPlaybackIdentityManager: () => ({
          acquire: async () => ({ device_id: '1000000000000901', iid: '1000000000000902',
            cdid: '00000000-0000-4000-8000-000000000903' }),
          status: () => ({ state: 'ready' }),
        }),
        registerPlaybackDevice: async () => ({}),
      };
      if (name === 'node:timers/promises') return {
        setTimeout: async (ms, value) => value,
      };
      if (name === 'axios') return async config => {
        const pathname = new URL(config.url).pathname;
        const route = pathname.includes('/video_tab/') ? 'video-tab'
          : pathname.includes('/video_model/v1') ? 'video-model'
            : new URL(config.url).hostname === 'reading.snssdk.com' ? 'preload-primary' : 'preload-alternate';
        calls.push({ route, method: config.method, url: config.url, data: config.data, timeout: config.timeout });
        return handlers[route](config, calls.length);
      };
      return localRequire(name);
    },
  }, { filename });
  return {
    calls, events,
    run(options = {}) {
      return module.exports.fetchAppPlayUrl(vid, { ...options, onPlaybackEvent: event => events.push(event) });
    },
  };
}

const emptyRoutes = { 'preload-primary': empty, 'preload-alternate': empty, 'video-tab': empty, 'video-model': empty };

test('an automatic request upgrades a 720P preload model to the 1080P tab rendition', async () => {
  const f = fixture({ ...emptyRoutes,
    'preload-primary': () => preloadResponse(only(720)),
    'video-tab': () => tabResponse(only(1080)),
    'video-model': () => assert.fail('a satisfied upgrade must stop before the single-video route'),
  });
  const result = await f.run({ quality: 'auto', allowLowerQuality: true });
  assert.equal(result.routeId, 'video-tab');
  assert.equal(result.variants[0].quality, '1080p');
  assert.equal(result.url, urlFor('1080p'));
  assert.deepEqual(f.calls.map(call => call.route), ['preload-primary', 'preload-alternate', 'video-tab']);
});

test('a strict 1080P request recovers through later App routes after a 720P primary model', async () => {
  const f = fixture({ ...emptyRoutes,
    'preload-primary': () => preloadResponse(only(720)),
    'video-tab': () => tabResponse(only(1080)),
  });
  const result = await f.run({ quality: '1080p' });
  assert.equal(result.routeId, 'video-tab');
  assert.equal(result.width, 1080);
  assert.equal(result.height, 2160);
  assert.equal(result.url, urlFor('1080p'));
  assert.deepEqual(f.calls.map(call => call.route), ['preload-primary', 'preload-alternate', 'video-tab']);
});

test('the single-video route can provide the missing 1080P rendition', async () => {
  const f = fixture({ ...emptyRoutes,
    'preload-primary': () => preloadResponse(only(720)),
    'video-model': () => singleVideoResponse(only(1080)),
  });
  const result = await f.run({ quality: 'auto', allowLowerQuality: true });
  assert.equal(result.routeId, 'app-video-model');
  assert.equal(result.variants[0].quality, '1080p');
  assert.equal(result.duration, duration);
  assert.deepEqual(f.calls.map(call => call.route), ['preload-primary', 'preload-alternate', 'video-tab', 'video-model']);
});

test('an explicit 1080P request still rejects when every App route only has 720P', async () => {
  const f = fixture({ ...emptyRoutes,
    'preload-primary': () => preloadResponse(only(720)),
    'preload-alternate': () => preloadResponse(only(720)),
    'video-tab': () => tabResponse(only(720)),
    'video-model': () => singleVideoResponse(only(720)),
  });
  await assert.rejects(f.run({ quality: '1080p' }), { code: 'QUALITY_UNAVAILABLE' });
  assert.deepEqual(f.calls.map(call => call.route), ['preload-primary', 'preload-alternate', 'video-tab', 'video-model']);
});

test('a 1080P primary model needs no upgrade request', async () => {
  const f = fixture({ ...emptyRoutes,
    'preload-primary': () => preloadResponse(only(1080)),
    'preload-alternate': () => assert.fail('an already adequate model must not be re-fetched'),
  });
  const result = await f.run({ quality: 'auto', allowLowerQuality: true });
  assert.equal(result.routeId, 'preload-primary');
  assert.equal(result.variants[0].quality, '1080p');
  assert.equal(f.calls.length, 1);
});

test('a manual 720P request keeps the 720P choice without probing higher renditions', async () => {
  const f = fixture({ ...emptyRoutes,
    'preload-primary': () => preloadResponse(model([row(720, '720p'), row(1080, '1080p')])),
    'preload-alternate': () => assert.fail('an explicit 720P request must not upgrade to 1080P'),
  });
  const result = await f.run({ quality: '720p' });
  assert.equal(result.routeId, 'preload-primary');
  assert.equal(result.width, 720);
  assert.equal(result.url, urlFor('720p'));
  assert.equal(f.calls.length, 1);
});

test('failed upgrade candidates keep the playable lower-resolution primary result', async () => {
  const f = fixture({ ...emptyRoutes,
    'preload-primary': () => preloadResponse(only(720)),
    'preload-alternate': () => { throw Object.assign(new Error('temporary'), { code: 'ETIMEDOUT' }); },
    'video-tab': () => ({ status: 503, headers: {}, data: '' }),
    'video-model': () => { throw Object.assign(new Error('temporary'), { code: 'ECONNRESET' }); },
  });
  const result = await f.run({ quality: 'auto', allowLowerQuality: true });
  assert.equal(result.routeId, 'preload-primary');
  assert.equal(result.url, urlFor('720p'));
  assert.equal(result.variants[0].quality, '720p');
  assert.deepEqual(f.calls.map(call => call.route), ['preload-primary', 'preload-alternate', 'video-tab', 'video-model']);
  const attempted = f.events.filter(event => event.type === 'source-request').map(event => [event.routeId, event.modelValid]);
  assert.deepEqual(attempted, [['preload-primary', true], ['preload-alternate', false], ['video-tab', false], ['app-video-model', false]]);
});
