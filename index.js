const express = require('express');
const { createServer } = require('http');
const { performance } = require('perf_hooks');
const { randomUUID } = require('crypto');
const { Server } = require('socket.io');
const ip = require('ip');
const path = require('path');
const { movieDuration } = require('./lib/media');

function createApplication() {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer);
  const startedAt = performance.now();
  const timeline = {
    id: randomUUID(),
    src: '/gandalfSax.mp4',
    duration: movieDuration(path.join(__dirname, 'client', 'gandalfSax.mp4'))
  };
  const now = () => performance.now() - startedAt;
  app.use('/', express.static(path.join(__dirname, 'client')));

  let onlineChanged = false;
  const onlineTimer = setInterval(() => {
    if (onlineChanged) {
      io.emit('online', io.engine.clientsCount);
      onlineChanged = false;
    }
  }, 10000);
  onlineTimer.unref();
  httpServer.on('close', () => clearInterval(onlineTimer));

  io.on('connection', socket => {
    onlineChanged = true;
    socket.emit('online', io.engine.clientsCount);
    socket.emit('timeline', timeline);
    let lastClockRequest = -Infinity;

    socket.on('clock', reply => {
      const received = now();
      if (typeof reply !== 'function') return;
      // Per-connection limit; normal calibration samples are spaced by 200 ms.
      if (received - lastClockRequest < 150) {
        reply({ retry: true });
        return;
      }
      lastClockRequest = received;
      reply({ id: timeline.id, received, sent: now() });
    });

    socket.on('disconnect', () => { onlineChanged = true; });
  });

  return { app, httpServer, io, timeline };
}

if (require.main === module) {
  const { httpServer } = createApplication();
  const port = process.env.PORT || 80;
  httpServer.listen(port, () => {
    console.log(`Server started\nURL: http://${ip.address()}:${port}`);
  });
}

module.exports = { createApplication };
