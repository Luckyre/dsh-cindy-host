import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { startHost } from '../src/host.js';
const ON = { transportEnabled: true, remoteControlEnabled: false, controllers: {} };
const OFF = { ...ON, transportEnabled: false };
const session = { deviceId: 'self', accessToken: 'access', refreshToken: 'refresh', authBaseUrl: 'https://auth.cindy.com.cn' };
const tick = () => new Promise(resolve => setImmediate(resolve));
class Socket extends EventEmitter { readyState = 1; send() {} close() {} }
async function harness(options = {}, settings = ON) {
  const sockets = [], timers = new Map(); let id = 0;
  const runtime = await startHost(undefined, settings, {
    resolveSession: async () => ({ ok: true, session }), openSocket: credential => { const socket = new Socket(); socket.credential = credential; sockets.push(socket); return socket; },
    heartbeatMs: 0, setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimeout: id => timers.delete(id),
    listDevices: async () => ({ devices: [] }), ...options,
  });
  return { runtime, sockets, timers };
}

test('4410 is terminal, including error-before-close; ordinary reconnect and off/on cannot clear removal', async t => {
  const h = await harness(); t.after(() => h.runtime.stop());
  const socket = h.sockets[0];
  socket.emit('open'); socket.emit('error', new Error('SECRET')); socket.emit('close', 4410, 'SECRET');
  await tick();
  assert.equal(h.runtime.getStatus().state, 'failed');
  assert.equal(h.runtime.getStatus().host, null);
  assert.equal(h.runtime.getStatus().deviceRecovery.closeCode, 4410);
  assert.doesNotMatch(JSON.stringify(h.runtime.getStatus()), /SECRET/);
  assert.equal(h.timers.size, 0);
  assert.equal((await h.runtime.reconnectNow()).code, 'DEVICE_REMOVED');
  await h.runtime.connect(); assert.equal(h.sockets.length, 1);
  await h.runtime.updateSettings(OFF); await h.runtime.updateSettings(ON);
  assert.equal(h.sockets.length, 1); assert.equal(h.timers.size, 0);
});

test('ordinary close still schedules retry and error-only has a bounded retry fallback', async t => {
  const h = await harness(); t.after(() => h.runtime.stop());
  h.sockets[0].emit('close', 1006); await tick();
  assert.equal(h.runtime.getStatus().state, 'connecting');
  assert.equal(h.timers.size, 1);
  await h.runtime.reconnectNow();
  h.sockets[0].emit('close', 4410); // old socket must not poison new owner
  assert.equal(h.runtime.getStatus().deviceRecovery.required, false);
  h.sockets[1].emit('error', new Error('no close'));
  const fallback = [...h.timers.values()].find(x => x.ms === 1000); assert.ok(fallback);
  fallback.fn(); await tick();
  assert.equal(h.runtime.getStatus().state, 'connecting');
});

test('rejoin is explicit, single-flight, then connects without claiming phone success', async t => {
  let finish, count = 0;
  const h = await harness({ fetch: async (url, request) => { count++; assert.equal(request.body, '{}'); return new Promise(resolve => { finish = resolve; }); } });
  t.after(() => h.runtime.stop());
  h.sockets[0].emit('close', 4410); await tick(); assert.equal(count, 0);
  const pending = h.runtime.rejoinDevice();
  await tick();
  assert.equal((await h.runtime.rejoinDevice()).code, 'RECOVERY_BUSY');
  finish({ ok: true, json: async () => ({ deviceId: 'self', rejoined: true }) });
  assert.equal((await pending).ok, true); assert.equal(count, 1); assert.equal(h.sockets.length, 2);
  assert.equal(h.runtime.getStatus().deviceRecovery.required, false);
  assert.equal(h.runtime.getStatus().host, null);
  assert.notEqual(h.runtime.getStatus().state, 'connected');
});

for (const action of ['off', 'stop', 'identity']) test(`late rejoin completion after ${action} cannot connect or restore state`, async t => {
  let finish, requestSignal;
  const h = await harness({ fetch: async (_, req) => { requestSignal = req.signal; return new Promise(resolve => { finish = resolve; }); } });
  t.after(() => h.runtime.stop());
  h.sockets[0].emit('close', 4410); await tick();
  const pending = h.runtime.rejoinDevice();
  await tick();
  if (action === 'off') await h.runtime.updateSettings(OFF);
  else if (action === 'stop') await h.runtime.stop();
  else await h.runtime.beginIdentityChange();
  assert.equal(requestSignal.aborted, true);
  finish({ ok: true, json: async () => ({ rejoined: true, deviceId: 'self' }) });
  assert.equal((await pending).ok, false); assert.equal(h.sockets.length, 1);
  assert.equal(h.runtime.getStatus().deviceRecovery.rejoining, false);
  assert.equal((await h.runtime.rejoinDevice()).ok, false);
});

test('failed rejoin retains removal and allows another explicit attempt, not a timer', async t => {
  let count = 0;
  const h = await harness({ fetch: async () => { count++; return { ok: false, status: 404 }; } }); t.after(() => h.runtime.stop());
  h.sockets[0].emit('close', 4410); await tick();
  assert.equal((await h.runtime.rejoinDevice()).statusCode, 404);
  assert.equal(h.runtime.getStatus().deviceRecovery.required, true);
  assert.match(h.runtime.getStatus().deviceRecovery.lastError, /不支持/);
  assert.equal(h.timers.size, 0); assert.equal(count, 1);
});

test('newly saved login is used for first hello before refresh; later normal reconnect refreshes', async t => {
  let stored = { ...session }, refreshes = 0;
  const ports = { loadSession: async () => stored, saveSession: async value => { stored = value; }, refreshStoredSession: async value => { refreshes++; return { ok: true, session: { ...value, accessToken: 'renewed' } }; } };
  const h = await harness({ resolveSession: undefined, initialSession: session, credentialPorts: ports }); t.after(() => h.runtime.stop());
  assert.equal(refreshes, 0); assert.equal(h.sockets[0].credential.accessToken, 'access');
  h.sockets[0].emit('close', 1006); await tick(); await h.runtime.reconnectNow();
  assert.equal(refreshes, 1); assert.equal(h.sockets[1].credential.accessToken, 'renewed');
});

test('login while initially off retains fresh proof for the first explicit switch-on', async t => {
  let refreshes = 0;
  const h = await harness({ resolveSession: undefined, initialSession: session, credentialPorts: {
    loadSession: async () => session, refreshStoredSession: async () => { refreshes++; return { ok: true, session: { ...session, accessToken: 'rotated' } }; },
  } }, OFF); t.after(() => h.runtime.stop());
  assert.equal(h.sockets.length, 0); assert.equal(refreshes, 0);
  await h.runtime.updateSettings(ON);
  assert.equal(refreshes, 0); assert.equal(h.sockets[0].credential.accessToken, 'access');
});

test('starting a new authentication attempt cancels pending recovery without deleting the existing login', async t => {
  let finish;
  const h = await harness({ fetch: async () => new Promise(resolve => { finish = resolve; }) }); t.after(() => h.runtime.stop());
  h.sockets[0].emit('close', 4410); await tick();
  const pending = h.runtime.rejoinDevice(); await tick();
  h.runtime.cancelDeviceRecovery();
  finish({ ok: true, json: async () => ({ deviceId: 'self', rejoined: true }) });
  assert.equal((await pending).ok, false); assert.equal(h.sockets.length, 1);
  assert.equal(h.runtime.getStatus().deviceRecovery.required, true);
  assert.equal(h.runtime.getStatus().login.authenticated, true);
});

test('cancelling recovery after HTTP success fences its pending credential resolution and socket', async t => {
  let reads = 0, finishRead;
  const h = await harness({ resolveSession: async () => {
    if (++reads === 1) return { ok: true, session };
    return new Promise(resolve => { finishRead = resolve; });
  }, fetch: async () => ({ ok: true, json: async () => ({ deviceId: 'self', rejoined: true }) }) });
  t.after(() => h.runtime.stop()); h.sockets[0].emit('close', 4410); await tick();
  const pending = h.runtime.rejoinDevice(); await tick(); assert.equal(reads, 2);
  h.runtime.cancelDeviceRecovery();
  finishRead({ ok: true, session });
  assert.equal((await pending).ok, false); assert.equal(h.sockets.length, 1);
  assert.equal(h.runtime.getStatus().state, 'disconnected'); assert.equal(h.timers.size, 0);
});

test('initial login cannot import a different stored owner and an off switch never handshakes', async t => {
  const h = await harness({ resolveSession: undefined, initialSession: session, credentialPorts: { loadSession: async () => ({ ...session, accessToken: 'other' }) } });
  t.after(() => h.runtime.stop()); assert.equal(h.sockets.length, 0);
  const off = await harness({ initialSession: session }, OFF); t.after(() => off.runtime.stop());
  assert.equal(off.sockets.length, 0);
});
