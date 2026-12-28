import { auth } from './firebase.js';

export class ApiError extends Error {
  constructor(message, status = 0, payload = {}) {
    super(message);
    this.status = status;
    this.code = payload.code || null;
    this.hint = payload.hint || null;
    this.clientIp = payload.clientIp || null;
  }
}

export async function apiRequest(url, { method = 'GET', body, requireAuth = false } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  if (auth.currentUser) {
    const token = await auth.currentUser.getIdToken();
    headers.Authorization = `Bearer ${token}`;
  } else if (requireAuth) {
    throw new ApiError('Sign in with Google to continue.', 401, { code: 'AUTH_REQUIRED' });
  }

  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }

  if (!res.ok) {
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data);
  }
  return data;
}
