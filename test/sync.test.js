const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  positionAt, phaseError, clockSample, estimateClock, playbackRate
} = require('../client/sync-math');
const { movieDuration } = require('../lib/media');
const path = require('path');

test('timeline preserves remainder across loops, including negative offsets', () => {
  assert.equal(positionAt(120000, 117), 3);
  assert.equal(positionAt(-100, 117), 116.9);
  assert.ok(Math.abs(positionAt(117539 * 1000 + 20, 117.539) - 0.02) < 1e-8);
});

test('phase error takes the shortest path across the loop boundary', () => {
  assert.ok(Math.abs(phaseError(0.1, 116.9, 117) - 0.2) < 1e-10);
  assert.ok(Math.abs(phaseError(116.9, 0.1, 117) + 0.2) < 1e-10);
});

test('clock estimation removes server processing time', () => {
  assert.deepEqual(clockSample(100, 140, 1120, 1125), { offset: 1002.5, rtt: 35 });
  assert.equal(clockSample(100, 90, 100, 101), null);
  assert.equal(clockSample(100, 110, 100, 120), null);
  assert.equal(clockSample(NaN, 110, 100, 101), null);
});

test('low RTT samples exclude queueing outliers', () => {
  const estimate = estimateClock([
    { offset: 100, rtt: 10 },
    { offset: 101, rtt: 12 },
    { offset: 99, rtt: 14 },
    { offset: 400, rtt: 600 }
  ]);
  assert.equal(estimate.offset, 100);
  assert.equal(estimate.uncertainty, 8);
  assert.equal(estimateClock([]), null);
});

test('rate correction has a dead band and bounded audio-friendly speed changes', () => {
  assert.equal(playbackRate(0.01), 1);
  assert.equal(playbackRate(0.1), 1.02);
  assert.equal(playbackRate(-0.1), 0.98);
  assert.ok(playbackRate(0.02) > 1);
  assert.equal(playbackRate(0.8), 1.08);
  assert.equal(playbackRate(-0.8), 0.92);
});

test('reads exact duration from the provided MP4 without decoding media', () => {
  assert.equal(movieDuration(path.join(__dirname, '../client/gandalfSax.mp4')), 117.539);
});
