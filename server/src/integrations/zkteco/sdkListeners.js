const LEAK_PRONE_EVENTS = ['data', 'message', 'close'];

function currentSocket(zk) {
  return zk.connectionType === 'udp' ? zk.zklibUdp?.socket : zk.zklibTcp?.socket;
}

// node-zklib leaves its socket listeners attached after a bulk download. On a
// long-lived connection each leftover listener keeps buffering every later
// download, so memory grows with every poll until the socket closes. Remove
// whatever the operation added and leave the listeners that existed before it.
// Run it inside the SDK queue: a listener added by overlapping work on the same
// socket would be removed too.
async function withListenerCleanup(zk, operation) {
  const socket = currentSocket(zk);
  if (!socket) return operation();
  const existing = new Map(
    LEAK_PRONE_EVENTS.map((event) => [event, new Set(socket.rawListeners(event))]),
  );
  try {
    return await operation();
  } finally {
    existing.forEach((listeners, event) => {
      socket.rawListeners(event)
        .filter((listener) => !listeners.has(listener))
        .forEach((listener) => socket.removeListener(event, listener));
    });
  }
}

function fetchAttendances(zk) {
  return withListenerCleanup(zk, () => zk.getAttendances());
}

function fetchUsers(zk) {
  return withListenerCleanup(zk, () => zk.getUsers());
}

module.exports = { withListenerCleanup, fetchAttendances, fetchUsers };
