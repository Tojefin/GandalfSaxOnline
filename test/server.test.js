const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { io } = require('socket.io-client');
const { createApplication } = require('../index');

function clockRequest(client) {
  return new Promise((resolve, reject) => {
    client.timeout(1000).emit('clock', (error, response) => error ? reject(error) : resolve(response));
  });
}

test('server exposes one monotonic timeline and supports both Socket.IO transports', { timeout: 10000 }, async t => {
  const { httpServer, io: server, timeline } = createApplication();
  httpServer.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');
  const url = `http://127.0.0.1:${httpServer.address().port}`;
  const clients = [];
  t.after(async () => {
    clients.forEach(client => client.disconnect());
    await new Promise(resolve => server.close(resolve));
  });

  for (const transport of ['websocket', 'polling']) {
    const client = io(url, { transports: [transport], reconnection: false });
    clients.push(client);
    const configuration = await new Promise((resolve, reject) => {
      client.once('timeline', resolve);
      client.once('connect_error', reject);
    });
    assert.deepEqual(configuration, timeline);
    assert.equal(configuration.duration, 117.539);

    const sample = await clockRequest(client);
    assert.equal(sample.id, timeline.id);
    assert.ok(sample.sent >= sample.received);
    assert.ok(sample.received >= 0);
    const limited = await clockRequest(client);
    assert.deepEqual(limited, { retry: true });
    await new Promise(resolve => setTimeout(resolve, 180));
    const next = await clockRequest(client);
    assert.ok(next.received > sample.received);
  }

  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('/sync.js'));
  const script = await fetch(`${url}/socket.io/socket.io.js`);
  assert.equal(script.status, 200);
  const media = await fetch(`${url}/gandalfSax.mp4`, { headers: { Range: 'bytes=0-31' } });
  assert.equal(media.status, 206);
  assert.equal((await media.arrayBuffer()).byteLength, 32);
});
