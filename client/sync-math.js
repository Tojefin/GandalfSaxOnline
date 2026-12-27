(function (root) {
  'use strict';

  const modulo = (value, divisor) => ((value % divisor) + divisor) % divisor;
  const positionAt = (serverTimeMs, duration) => modulo(serverTimeMs / 1000, duration);
  const phaseError = (target, actual, duration) =>
    modulo(target - actual + duration / 2, duration) - duration / 2;

  function clockSample(localSent, localReceived, serverReceived, serverSent) {
    const values = [localSent, localReceived, serverReceived, serverSent];
    if (!values.every(Number.isFinite) || localReceived < localSent || serverSent < serverReceived) {
      return null;
    }
    const rtt = localReceived - localSent - (serverSent - serverReceived);
    if (rtt < 0 || rtt > 3000) return null;
    return {
      offset: ((serverReceived - localSent) + (serverSent - localReceived)) / 2,
      rtt
    };
  }

  function estimateClock(samples) {
    if (!samples.length) return null;
    const best = [...samples].sort((a, b) => a.rtt - b.rtt).slice(0, 3);
    const offsets = best.map(sample => sample.offset).sort((a, b) => a - b);
    const offset = offsets[Math.floor(offsets.length / 2)];
    return {
      offset,
      // An estimate, not a bound on display latency or network asymmetry.
      uncertainty: Math.max(...best.map(sample => sample.rtt / 2 + Math.abs(sample.offset - offset)))
    };
  }

  function playbackRate(error) {
    if (Math.abs(error) <= 0.012) return 1;
    const limit = Math.abs(error) > 0.1 ? 0.08 : 0.02;
    return 1 + Math.max(-limit, Math.min(limit, error * 0.5));
  }

  const api = { positionAt, phaseError, clockSample, estimateClock, playbackRate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SyncMath = api;
})(globalThis);
