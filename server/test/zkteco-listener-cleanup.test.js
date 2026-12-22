const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { fetchAttendances } = require('../src/integrations/zkteco/sdkListeners');

// Mimics node-zklib: every download leaves a data and a close listener behind.
function leakyDevice({ fail = false } = {}) {
  const socket = new EventEmitter();
  return {
    connectionType: 'tcp',
    zklibTcp: { socket },
    async getAttendances() {
      socket.on('data', () => {});
      socket.once('close', () => {});
      await Promise.resolve();
      if (fail) throw new Error('TIMEOUT_ON_WRITING_MESSAGE');
      return { data: [{ deviceUserId: '7' }] };
    },
  };
}

test('repeated downloads do not accumulate socket listeners', async () => {
  const zk = leakyDevice();
  const { socket } = zk.zklibTcp;
  let realtimeEvents = 0;
  let closeEvents = 0;
  socket.on('data', () => { realtimeEvents += 1; });
  socket.once('close', () => { closeEvents += 1; });

  for (let i = 0; i < 50; i += 1) {
    const response = await fetchAttendances(zk);
    assert.equal(response.data.length, 1);
  }

  assert.equal(socket.listenerCount('data'), 1);
  assert.equal(socket.listenerCount('close'), 1);
  socket.emit('data', Buffer.alloc(1));
  socket.emit('close');
  assert.equal(realtimeEvents, 1, 'the realtime listener must survive a download');
  assert.equal(closeEvents, 1, 'the reconnect listener must survive a download');
});

test('listeners are removed when a download fails', async () => {
  const zk = leakyDevice({ fail: true });
  await assert.rejects(fetchAttendances(zk), /TIMEOUT_ON_WRITING_MESSAGE/);
  assert.equal(zk.zklibTcp.socket.listenerCount('data'), 0);
  assert.equal(zk.zklibTcp.socket.listenerCount('close'), 0);
});
