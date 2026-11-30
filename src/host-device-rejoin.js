import { sessionEndpoints, relayForEndpoints } from './cindy-auth-endpoints.js';

/** One explicit local-user action, never a reconnect fallback. No arbitrary target or URL. */
export async function rejoinAccountDevice({ session, relayUrl, fetchImpl = fetch, signal, timeoutMs = 10000 }) {
  const fail = (statusCode, code, message) => ({ ok: false, statusCode, code, message });
  if (!session?.accessToken || !session?.deviceId) return fail(401, 'LOGIN_REQUIRED', '请先登录 Cindy，再重新加入此设备');
  let endpoints;
  try { endpoints = sessionEndpoints(session); } catch { /* fail closed below */ }
  if (!endpoints || relayForEndpoints(endpoints) !== relayUrl) return fail(409, 'REJOIN_REALM_MISMATCH', '账号区域或连接地址已改变，未重新加入设备');
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetchImpl(endpoints.deviceLinkApiBaseUrl + '/api/device-link/rejoin', {
      method: 'POST', headers: { Authorization: 'Bearer ' + session.accessToken, 'content-type': 'application/json', accept: 'application/json' },
      body: '{}', redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      const messages = {
        401: '登录态已过期，请在此设置页退出后重新登录，再打开连接开关',
        403: '服务拒绝此设备重新加入，请检查当前账号',
        404: '当前服务不支持重新加入，请在此设置页退出后重新登录，再打开连接开关',
        405: '当前服务不支持重新加入，请在此设置页退出后重新登录，再打开连接开关',
        409: '设备登记状态冲突，请稍后重试',
        429: '重新加入请求过于频繁，请稍后重试',
      };
      return fail(response.status >= 400 && response.status <= 599 ? response.status : 502, 'REJOIN_REJECTED', messages[response.status] ?? '设备重新加入失败，请稍后重试');
    }
    const body = await response.json();
    if (body?.rejoined !== true || body.deviceId !== session.deviceId) return fail(502, 'REJOIN_UNCONFIRMED', '服务未确认当前设备重新加入，请重试');
    return { ok: true, deviceId: session.deviceId, rejoined: true };
  } catch {
    return fail(signal?.aborted ? 409 : 502, signal?.aborted ? 'REJOIN_CANCELLED' : 'REJOIN_UNCONFIRMED',
      signal?.aborted ? '连接已关闭或身份已改变；未继续连接，服务端登记结果可能已生效' : '无法确认重新加入结果，请检查网络后重试');
  }
}
