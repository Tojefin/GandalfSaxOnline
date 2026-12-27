// Protocol-only load check. Does not download or play the video.
const { io } = require('socket.io-client');
const { monitorEventLoopDelay } = require('perf_hooks');
const { once } = require('events');
const { createApplication } = require('../index');

async function main() {
  const count = Number(process.env.CLIENTS || 1000);
  if (!Number.isInteger(count) || count < 1 || count > 10000) throw new Error('Invalid CLIENTS');
  const { httpServer, io: server } = createApplication();
  httpServer.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');
  const url = `http://127.0.0.1:${httpServer.address().port}`;
  const clients = [];
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  const started = performance.now();
  let samples = 0;
  const rtts = [];
  try {
    // Stagger connections to avoid a synthetic all-at-once handshake spike.
    for (let batch = 0; batch < count; batch += 25) {
      await Promise.all(Array.from({ length: Math.min(25, count - batch) }, async () => {
        const client = io(url, { transports: ['websocket'], reconnection: false });
        clients.push(client);
        await new Promise((resolve, reject) => {
          client.once('timeline', resolve);
          client.once('connect_error', reject);
        });
      }));
    }
    await Promise.all(clients.map(async client => {
      await new Promise(resolve => setTimeout(resolve, Math.random() * 3000));
      for (let index = 0; index < 8; index++) {
        const sent = performance.now();
        const reply = await new Promise((resolve, reject) => {
          client.timeout(5000).emit('clock', (error, response) =>
            error ? reject(error) : resolve(response));
        });
        if (reply.retry || !Number.isFinite(reply.received)) throw new Error('Missing clock sample');
        rtts.push(performance.now() - sent);
        samples++;
        await new Promise(resolve => setTimeout(resolve, 200 + Math.random() * 50));
      }
    }));
    rtts.sort((a, b) => a - b);
    console.log(JSON.stringify({
      clients: clients.length, samples,
      elapsedSeconds: (performance.now() - started) / 1000,
      rttP95Ms: rtts[Math.floor(rtts.length * 0.95)],
      eventLoopP99Ms: delay.percentile(99) / 1e6,
      note: 'Local protocol check; client and server share one process. Not a video bandwidth or display-sync test.'
    }, null, 2));
  } finally {
    delay.disable();
    clients.forEach(client => client.disconnect());
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
