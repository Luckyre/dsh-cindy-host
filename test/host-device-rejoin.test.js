import test from 'node:test';
import assert from 'node:assert/strict';
import { rejoinAccountDevice } from '../src/host-device-rejoin.js';
const session = { accessToken: 'SECRET', deviceId: 'this-device', authBaseUrl: 'https://auth.cindy.com.cn' };
const relayUrl = 'wss://device-link.cindy.com.cn/api/device-link/ws';
const ok = () => ({ ok: true, json: async () => ({ rejoined: true, deviceId: session.deviceId }) });

test('rejoin sends exactly one official request for the authenticated device, with no target override', async () => {
  const calls = [];
  const result = await rejoinAccountDevice({ session, relayUrl, fetchImpl: async (...args) => { calls.push(args); return ok(); } });
  assert.equal(result.ok, true); assert.equal(calls.length, 1);
  const [url, request] = calls[0];
  assert.equal(url, 'https://device-link.cindy.com.cn/api/device-link/rejoin');
  assert.equal(request.method, 'POST'); assert.equal(request.body, '{}'); assert.equal(request.redirect, 'error');
  assert.equal(request.headers.Authorization, 'Bearer SECRET');
  assert.doesNotMatch(JSON.stringify(result), /SECRET/);
});

test('global accounts stay on the global rejoin endpoint', async () => {
  const result = await rejoinAccountDevice({ session: { ...session, authBaseUrl: 'https://auth.cindy.app' }, relayUrl: 'wss://device-link.cindy.app/api/device-link/ws',
    fetchImpl: async url => { assert.equal(url, 'https://device-link.cindy.app/api/device-link/rejoin'); return ok(); } });
  assert.equal(result.ok, true);
});

test('rejoin timeout aborts the request without resending or reporting success', async () => {
  let count = 0;
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const result = await rejoinAccountDevice({ session, relayUrl, timeoutMs: 10, fetchImpl: async (_, { signal }) => {
      count++;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } });
    assert.equal(count, 1); assert.equal(result.code, 'REJOIN_UNCONFIRMED'); assert.equal(result.ok, false);
  } finally { clearTimeout(keepAlive); }
});

test('rejoin rejects missing credentials, region mismatch and custom relays before I/O', async () => {
  const fetchImpl = () => assert.fail('must not send credentials');
  for (const value of [null, { ...session, authBaseUrl: 'https://evil.invalid' }]) {
    assert.equal((await rejoinAccountDevice({ session: value, relayUrl, fetchImpl })).ok, false);
  }
  assert.equal((await rejoinAccountDevice({ session, relayUrl: 'wss://device-link.cindy.app/api/device-link/ws', fetchImpl })).ok, false);
});

test('rejoin failure is bounded, secret-free, and never automatically retried', async () => {
  for (const status of [401, 403, 404, 405, 409, 429, 503]) {
    let calls = 0;
    const result = await rejoinAccountDevice({ session, relayUrl, fetchImpl: async () => { calls++; return { ok: false, status, json: async () => ({ message: 'SECRET' }) }; } });
    assert.equal(calls, 1); assert.equal(result.ok, false); assert.equal(result.statusCode, status);
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  }
  for (const body of [{}, { rejoined: true, deviceId: 'other' }]) {
    assert.equal((await rejoinAccountDevice({ session, relayUrl, fetchImpl: async () => ({ ok: true, json: async () => body }) })).code, 'REJOIN_UNCONFIRMED');
  }
  const controller = new AbortController(); controller.abort();
  const cancelled = await rejoinAccountDevice({ session, relayUrl, signal: controller.signal, fetchImpl: async (_, opts) => { opts.signal.throwIfAborted(); } });
  assert.equal(cancelled.code, 'REJOIN_CANCELLED');
});
