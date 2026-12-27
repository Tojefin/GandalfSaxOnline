/* global io, SyncMath */
(() => {
  'use strict';

  const video = document.querySelector('video');
  const status = document.querySelector('.sync-status');
  const online = document.querySelector('.online');
  const socket = io();
  const { positionAt, phaseError, clockSample, estimateClock, playbackRate } = SyncMath;
  let timeline = null;
  let clock = null;
  let clockUpdatedAt = -Infinity;
  let generation = 0;
  let calibrationTimer;
  let lastCorrection = -Infinity;
  let lastSeek = -Infinity;
  let pendingSeek = null;
  let settleUntil = -Infinity;
  let seekLead = 0;
  let seekSamples = 0;
  let lastStatus = -Infinity;
  let needsAlignment = true;
  let lastError = null;
  const frameCallbacks = typeof video.requestVideoFrameCallback === 'function';

  online.addEventListener('click', () => {
    status.hidden = !status.hidden;
    online.setAttribute('aria-expanded', String(!status.hidden));
    online.title = status.hidden ? 'Показать техническую информацию' : 'Скрыть техническую информацию';
  });

  function mediaMatches() {
    return timeline && Number.isFinite(video.duration) &&
      Math.abs(video.duration - timeline.duration) <= 0.05;
  }

  function updateStatus(now = performance.now()) {
    if (now - lastStatus < 500) return;
    lastStatus = now;
    if (!timeline || !clock) status.textContent = 'Сверка часов…';
    else if (!mediaMatches()) status.textContent = 'Метаданные видео отсутствуют или длительность отличается';
    else if (document.hidden) status.textContent = 'Фоновая вкладка: точность не гарантируется';
    else if (video.paused) status.textContent = 'Пауза — при запуске вернёмся в общий эфир';
    else if (video.readyState < 3) status.textContent = 'Буферизация…';
    else {
      const error = lastError === null ? '—' : `${Math.round(lastError * 1000)} мс`;
      const stale = now - clockUpdatedAt > 60000 ? ' · часы устарели' : '';
      status.textContent = `Отклонение: ${error} · оценка ошибки часов: ${Math.ceil(clock.uncertainty)} мс` +
        ` · скорость: ${video.playbackRate.toFixed(3)}` +
        ` · компенсация перемотки: ${Math.round(seekLead * 1000)} мс` +
        (pendingSeek ? ' · ожидание кадра после перемотки' : '') +
        (frameCallbacks ? '' : ' · без контроля вывода кадров') +
        (socket.connected ? '' : ' · нет связи') + stale;
    }
  }

  function correct(localTime, mediaTime, force = false, displayedFrame = false) {
    if (!clock || !mediaMatches() || document.hidden || video.paused || video.seeking ||
        video.readyState < 3) return;
    const now = performance.now();
    if (pendingSeek) {
      // seeked/playing can precede the actual decoded frame on mobile devices.
      if (!pendingSeek.ready || (frameCallbacks && !displayedFrame)) return;
      const age = localTime - pendingSeek.started;
      const target = positionAt(localTime + clock.offset, timeline.duration);
      const residual = phaseError(target, mediaTime, timeline.duration);
      // Learn effective lost playback time, not just seeked-event latency.
      // Ignore long stalls and samples spanning a clock recalibration.
      if (age >= 0 && age < 2000 && Math.abs(clock.offset - pendingSeek.offset) < 10) {
        const delay = Math.max(0, Math.min(1, pendingSeek.lead + residual));
        seekLead = seekSamples ? seekLead * 0.5 + delay * 0.5 : delay;
        seekSamples++;
      }
      pendingSeek = null;
      settleUntil = now + 1200;
      lastSeek = now;
      needsAlignment = false;
      force = true;
    }
    if (!force && localTime - lastCorrection < 100) return;
    lastCorrection = localTime;
    const target = positionAt(localTime + clock.offset, timeline.duration);
    const error = phaseError(target, mediaTime, timeline.duration);
    lastError = error;
    // Let rate correction recover sub-second lag without repeatedly stalling
    // the decoder. A new hard seek is allowed only after a recovery window.
    if ((needsAlignment || Math.abs(error) > 1) &&
        Math.abs(error) > 0.012 && now >= settleUntil &&
        (needsAlignment || now - lastSeek > 8000)) {
      const currentTarget = positionAt(now + clock.offset + seekLead * 1000, timeline.duration);
      lastSeek = now;
      pendingSeek = { started: now, offset: clock.offset, lead: seekLead, ready: false };
      needsAlignment = false;
      video.playbackRate = 1;
      video.currentTime = currentTarget;
    } else {
      needsAlignment = false;
      video.playbackRate = playbackRate(error);
    }
    updateStatus();
  }

  function requestClock(token) {
    return new Promise(resolve => {
      if (!socket.connected || token !== generation) return resolve(null);
      const sent = performance.now();
      socket.timeout(3000).emit('clock', (error, response) => {
        const received = performance.now();
        if (error || token !== generation || !response || response.id !== timeline?.id) {
          return resolve(null);
        }
        resolve(clockSample(sent, received, response.received, response.sent));
      });
    });
  }

  async function calibrate(token, count) {
    const samples = [];
    for (let index = 0; index < count; index++) {
      if (token !== generation || !socket.connected) return;
      if (index) await new Promise(resolve => setTimeout(resolve, 200 + Math.random() * 50));
      const sample = await requestClock(token);
      if (sample) samples.push(sample);
    }
    if (token !== generation || !socket.connected) return;
    const estimate = estimateClock(samples);
    if (estimate) {
      const first = !clock;
      clock = estimate;
      clockUpdatedAt = performance.now();
      if (first) needsAlignment = true;
      correct(performance.now(), video.currentTime, true);
    }
    updateStatus();
    calibrationTimer = setTimeout(() => calibrate(token, 3),
      (estimate ? 20000 : 3000) + Math.random() * 10000);
  }

  function restartCalibration(count = 3) {
    clearTimeout(calibrationTimer);
    const token = ++generation;
    if (socket.connected && timeline) calibrate(token, count);
  }

  socket.on('timeline', configuration => {
    if (!configuration || typeof configuration.id !== 'string' ||
        configuration.src !== '/gandalfSax.mp4' ||
        !Number.isFinite(configuration.duration) || configuration.duration <= 0) return;
    timeline = configuration;
    pendingSeek = null;
    settleUntil = -Infinity;
    seekLead = 0;
    seekSamples = 0;
    lastSeek = -Infinity;
    lastCorrection = -Infinity;
    clock = null;
    lastError = null;
    needsAlignment = true;
    restartCalibration(8);
  });

  socket.on('disconnect', () => {
    clearTimeout(calibrationTimer);
    generation++;
    // Keep using the calibrated monotonic clock while temporarily offline.
    updateStatus();
  });
  socket.on('online', count => { online.textContent = `Онлайн: ${count}`; });

  video.addEventListener('play', () => {
    pendingSeek = null;
    needsAlignment = true;
  });
  video.addEventListener('playing', () => {
    // This also fires after our own seeks: it must not trigger another seek.
    correct(performance.now(), video.currentTime, true);
  });
  video.addEventListener('pause', () => {
    pendingSeek = null;
    video.playbackRate = 1;
  });
  video.addEventListener('loadedmetadata', () => {
    needsAlignment = true;
    updateStatus();
  });
  video.addEventListener('seeked', () => {
    if (pendingSeek) pendingSeek.ready = true;
    correct(performance.now(), video.currentTime, true);
  });
  document.addEventListener('visibilitychange', () => {
    needsAlignment = true;
    if (document.hidden) {
      pendingSeek = null;
      video.playbackRate = 1;
    }
    else {
      restartCalibration();
    }
    updateStatus();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) restartCalibration(8);
  });

  if (frameCallbacks) {
    const onFrame = (now, metadata) => {
      correct(metadata.expectedDisplayTime, metadata.mediaTime, false, true);
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  }
  setInterval(() => {
    if (!frameCallbacks) correct(performance.now(), video.currentTime);
    updateStatus();
  }, 250);
})();
