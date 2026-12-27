const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const math = require('../client/sync-math');

function harness(frameSupport = true) {
  let now = 100;
  let nextTimer = 0;
  let frame;
  let seeks = 0;
  let currentTime = 0;
  const timers = new Map();
  const videoEvents = {};
  const documentEvents = {};
  const socketEvents = {};
  const video = {
    duration: 117.539, paused: true, seeking: false, readyState: 4, playbackRate: 1,
    addEventListener(name, callback) { videoEvents[name] = callback; },
    get currentTime() { return currentTime; },
    set currentTime(value) { currentTime = value; seeks++; }
  };
  if (frameSupport) video.requestVideoFrameCallback = callback => { frame = callback; };
  const status = { textContent: '', hidden: true };
  const onlineEvents = {};
  const online = {
    textContent: '',
    attributes: { 'aria-expanded': 'false' },
    title: 'Показать техническую информацию',
    addEventListener(name, callback) { onlineEvents[name] = callback; },
    setAttribute(name, value) { this.attributes[name] = value; }
  };
  const document = {
    hidden: false,
    querySelector(selector) {
      return selector === 'video' ? video : selector === '.sync-status' ? status : online;
    },
    addEventListener(name, callback) { documentEvents[name] = callback; }
  };
  let clockRequests = 0;
  const socket = {
    connected: true,
    on(name, callback) { socketEvents[name] = callback; },
    timeout() { return this; },
    emit(name, callback) {
      assert.equal(name, 'clock');
      clockRequests++;
      callback(null, { id: 'timeline-1', received: now + 1000, sent: now + 1000 });
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../client/sync.js'), 'utf8'), {
    io: () => socket, SyncMath: math, document,
    window: { addEventListener() {} },
    performance: { now: () => now },
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, at: now + delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval() {},
    console
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  return {
    video, document, socket, status, online, onlineEvents, socketEvents, documentEvents, videoEvents,
    clockRequests: () => clockRequests,
    seeks: () => seeks,
    setNow(value) { now = value; },
    frame(mediaTime, expectedDisplayTime = now) {
      frame(now, { mediaTime, expectedDisplayTime });
    },
    async calibrate() {
      socketEvents.timeline({ id: 'timeline-1', duration: 117.539, src: '/gandalfSax.mp4' });
      await flush();
      for (let index = 0; index < 7; index++) {
        const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        timers.delete(id);
        now = timer.at;
        timer.callback();
        await flush();
      }
      assert.equal(clockRequests, 8);
    }
  };
}

test('client aligns on play, uses displayed frame timing, and corrects small drift smoothly', async () => {
  const h = harness();
  await h.calibrate();
  assert.equal(h.seeks(), 0, 'paused video must not be moved by clock calibration');
  h.setNow(10000);
  h.video.paused = false;
  h.videoEvents.play();
  h.videoEvents.playing();
  assert.ok(Math.abs(h.video.currentTime - 11) < 1e-9);
  assert.equal(h.seeks(), 1);
  h.setNow(10200);
  h.videoEvents.seeked();
  // Frame will display 10 ms after the callback; its phase matches that instant.
  h.frame(11.21, 10210);
  assert.equal(h.video.playbackRate, 1);
  h.setNow(10400);
  h.frame(11.38);
  assert.ok(h.video.playbackRate > 1 && h.video.playbackRate <= 1.02);
  assert.equal(h.seeks(), 1, 'small drift must not cause another seek');
  h.video.paused = true;
  h.videoEvents.pause();
  assert.equal(h.video.playbackRate, 1);
});

test('client skips hidden frames, retains clock offline, and re-aligns after buffering', async () => {
  const h = harness();
  await h.calibrate();
  h.setNow(10000);
  h.video.paused = false;
  h.videoEvents.playing();
  h.videoEvents.seeked();
  h.frame(h.video.currentTime);
  const initialSeeks = h.seeks();
  h.document.hidden = true;
  h.documentEvents.visibilitychange();
  h.setNow(20000);
  h.frame(1);
  assert.equal(h.seeks(), initialSeeks);
  h.document.hidden = false;
  h.socket.connected = false;
  h.socketEvents.disconnect();
  h.videoEvents.playing();
  assert.ok(Math.abs(h.video.currentTime - 21) < 1e-9);
  h.videoEvents.seeked();
  h.frame(21);
  h.video.readyState = 2;
  h.setNow(30000);
  h.frame(1);
  assert.ok(Math.abs(h.video.currentTime - 21) < 1e-9, 'do not seek while buffering');
  h.video.readyState = 4;
  h.videoEvents.playing();
  assert.ok(Math.abs(h.video.currentTime - 31) < 1e-9, 'a ten-second stall requires a new seek');
  assert.equal(h.video.playbackRate, 1);
});

test('slow mobile seek is measured on its first displayed frame, then recovered without seek loops', async () => {
  const h = harness();
  await h.calibrate();
  h.setNow(10000);
  h.video.paused = false;
  h.videoEvents.play();
  h.videoEvents.playing();
  assert.ok(Math.abs(h.video.currentTime - 11) < 1e-9);
  h.setNow(10100);
  h.frame(5); // Old decoded frame before seeked must not be used.
  h.videoEvents.seeked();
  assert.equal(h.video.playbackRate, 1);
  h.setNow(10600);
  h.videoEvents.playing();
  assert.equal(h.seeks(), 1);
  h.frame(11); // Decoder lost 600 ms while seeking.
  assert.equal(h.video.playbackRate, 1.08);
  assert.match(h.status.textContent, /компенсация перемотки: 600 мс/);

  h.setNow(12500);
  h.videoEvents.playing();
  h.frame(13.05);
  assert.equal(h.seeks(), 1, 'sub-second lag should use speed correction, not another seek');
  h.setNow(20000);
  h.frame(21);
  assert.equal(h.video.playbackRate, 1);

  // A later seek aims ahead by the learned delay.
  h.video.paused = true;
  h.videoEvents.pause();
  h.setNow(30000);
  h.video.paused = false;
  h.videoEvents.play();
  h.videoEvents.playing();
  assert.ok(Math.abs(h.video.currentTime - 31.6) < 1e-9);
  h.videoEvents.seeked();
  h.setNow(30600);
  h.frame(31.6);
  assert.equal(h.video.playbackRate, 1);
  assert.equal(h.seeks(), 2);
});

test('seek compensation wraps at loop boundary and ignores long buffering stalls', async () => {
  const h = harness();
  await h.calibrate();
  h.setNow(10000);
  h.video.paused = false;
  h.videoEvents.playing();
  h.videoEvents.seeked();
  h.setNow(10800);
  h.frame(11);
  h.video.paused = true;
  h.videoEvents.pause();
  h.setNow(116300);
  h.video.paused = false;
  h.videoEvents.play();
  h.videoEvents.playing();
  assert.ok(Math.abs(h.video.currentTime - 0.561) < 1e-9);
  h.videoEvents.seeked();
  h.setNow(121300);
  h.frame(0.561);
  assert.match(h.status.textContent, /компенсация перемотки: 800 мс/);
  assert.equal(h.seeks(), 2, 'first recovered frame should not immediately trigger another seek');
});

test('fallback without video frame callbacks completes seeks using seeked', async () => {
  const h = harness(false);
  await h.calibrate();
  h.setNow(10000);
  h.video.paused = false;
  h.videoEvents.playing();
  h.setNow(10600);
  h.videoEvents.seeked();
  assert.equal(h.video.playbackRate, 1.08);
  assert.match(h.status.textContent, /компенсация перемотки: 600 мс/);
});

test('800 ms decoder lag converges with speed correction instead of repeated seeks', async () => {
  const h = harness();
  await h.calibrate();
  h.setNow(10000);
  h.video.paused = false;
  h.videoEvents.playing();
  h.videoEvents.seeked();
  let media = 11;
  h.setNow(10800);
  h.frame(media);
  for (let now = 10900; now <= 25800; now += 100) {
    media += 0.1 * h.video.playbackRate;
    h.setNow(now);
    h.frame(media);
  }
  assert.equal(h.seeks(), 1);
  assert.ok(Math.abs(math.phaseError(26.8, media, 117.539)) < 0.025);
});

test('client refuses correction when media duration differs', async () => {
  const h = harness(false);
  await h.calibrate();
  h.video.duration = 100;
  h.video.paused = false;
  h.videoEvents.playing();
  assert.equal(h.seeks(), 0);
});

test('online button toggles diagnostics without affecting synchronization or the online count', async () => {
  const h = harness();
  assert.equal(h.status.hidden, true);
  assert.equal(h.online.attributes['aria-expanded'], 'false');
  assert.equal(h.online.title, 'Показать техническую информацию');
  h.onlineEvents.click();
  assert.equal(h.status.hidden, false);
  assert.equal(h.online.attributes['aria-expanded'], 'true');
  assert.equal(h.online.title, 'Скрыть техническую информацию');
  h.onlineEvents.click();

  h.socketEvents.online(1000);
  await h.calibrate();
  assert.equal(h.online.textContent, 'Онлайн: 1000');
  assert.equal(h.status.hidden, true, 'status updates must not unhide diagnostics');
  h.setNow(10000);
  h.video.paused = false;
  h.videoEvents.playing();
  assert.ok(Math.abs(h.video.currentTime - 11) < 1e-9);

  h.onlineEvents.click();
  assert.equal(h.status.hidden, false);
  assert.equal(h.online.attributes['aria-expanded'], 'true');
  assert.equal(h.online.title, 'Скрыть техническую информацию');
});
