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
        (frameCallbacks ? '' : ' · без контроля вывода кадров') +
        (socket.connected ? '' : ' · нет связи') + stale;
    }
  }

  function correct(localTime, mediaTime, force = false) {
    if (!clock || !mediaMatches() || document.hidden || video.paused || video.seeking ||
        video.readyState < 3) return;
    if (!force && localTime - lastCorrection < 100) return;
    lastCorrection = localTime;
    const target = positionAt(localTime + clock.offset, timeline.duration);
    const error = phaseError(target, mediaTime, timeline.duration);
    lastError = error;
    if ((needsAlignment || Math.abs(error) > 0.1) &&
        Math.abs(error) > 0.012 && performance.now() - lastSeek > 1500) {
      // Seek to "now", not a future frame's expected display time.
      const currentTarget = positionAt(performance.now() + clock.offset, timeline.duration);
      lastSeek = performance.now();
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

  video.addEventListener('play', () => { needsAlignment = true; });
  video.addEventListener('playing', () => {
    needsAlignment = true;
    correct(performance.now(), video.currentTime, true);
  });
  video.addEventListener('pause', () => { video.playbackRate = 1; });
  video.addEventListener('loadedmetadata', () => {
    needsAlignment = true;
    updateStatus();
  });
  video.addEventListener('seeked', () => correct(performance.now(), video.currentTime, true));
  document.addEventListener('visibilitychange', () => {
    needsAlignment = true;
    if (document.hidden) video.playbackRate = 1;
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
      correct(metadata.expectedDisplayTime, metadata.mediaTime);
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  }
  setInterval(() => {
    if (!frameCallbacks) correct(performance.now(), video.currentTime);
    updateStatus();
  }, 250);
})();
