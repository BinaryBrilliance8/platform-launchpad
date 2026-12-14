import assert from 'node:assert/strict';

export const root = new URL(process.env.BASE_URL || 'http://127.0.0.1:3099');
assert.ok(['http:', 'https:'].includes(root.protocol), 'BASE_URL must be an HTTP(S) URL');
assert.ok(!root.username && !root.password, 'Use a base URL without credentials');

export function fixture(title) {
  const start = Math.ceil((Date.now() + 86400000) / 1800000) * 1800000;
  return {
    title, timezone: 'Asia/Riyadh',
    slots: [0, 1, 24].map(offset => new Date(start + offset * 3600000).toISOString()),
  };
}

// Per-actor cookie jar simulates independent browsers. Never print cookie values.
export function browser() {
  const cookies = new Map();
  function headers() {
    const out = { origin: root.origin };
    if (cookies.size) out.cookie = Array.from(cookies).map(([k,v]) => k + '=' + v).join('; ');
    return out;
  }
  async function request(path = '', method = 'GET', json, accepted = [200]) {
    const h = headers();
    if (json !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(new URL('/api/polls' + path, root), {
      method, headers: h, redirect: 'error', signal: AbortSignal.timeout(15000),
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    const sent = res.headers.getSetCookie();
    for (const raw of sent) {
      const pair = raw.split(';', 1)[0];
      const i = pair.indexOf('=');
      if (i > 0) cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const data = await res.json();
    assert.ok(accepted.includes(res.status),
      method + ' ' + path + ' returned ' + res.status + ' ' + (data?.error || ''));
    return { data, status: res.status, setCookie: sent.length > 0 };
  }
  return { request, headers };
}
