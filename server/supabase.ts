import type express from 'express';

export type SupabaseSession = { access_token: string; refresh_token: string; expires_in?: number; user?: { id: string; email?: string } };
export type SupabaseUser = { id: string; email?: string };

export class SupabaseApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function supabaseConfig() {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, '');
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error('Supabase is not configured. Add SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in your environment settings.');
  return { url, key };
}

export async function supabaseRequest<T>(path: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
  const { url, key } = supabaseConfig();
  const headers = new Headers(init.headers);
  headers.set('apikey', key);
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
  if (init.body && !(init.body instanceof ArrayBuffer) && !(init.body instanceof Uint8Array) && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const response = await fetch(`${url}${path.startsWith('/') ? path : `/${path}`}`, { ...init, headers, signal: init.signal || AbortSignal.timeout(20000) });
  const text = await response.text();
  let body: unknown;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!response.ok) {
    const object = body && typeof body === 'object' ? body as Record<string, unknown> : undefined;
    const message = String(object?.message || object?.msg || object?.error_description || object?.error || `Supabase returned ${response.status}.`);
    throw new SupabaseApiError(response.status, message);
  }
  return body as T;
}

export async function supabaseAuth<T>(path: string, init: RequestInit = {}): Promise<T> {
  return supabaseRequest<T>(`/auth/v1/${path}`, init);
}

export function sessionFromRequest(req: express.Request) {
  const cookie = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('netra_sb_access='))?.slice('netra_sb_access='.length);
  const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined;
  return { accessToken: cookie || bearer, refreshToken: req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('netra_sb_refresh='))?.slice('netra_sb_refresh='.length) };
}

export function setSupabaseSession(res: express.Response, session: SupabaseSession) {
  const seconds = Math.max(60, Math.min(Number(session.expires_in) || 3600, 7 * 24 * 60 * 60));
  const common = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/' };
  res.cookie('netra_sb_access', session.access_token, { ...common, maxAge: seconds * 1000 });
  res.cookie('netra_sb_refresh', session.refresh_token, { ...common, maxAge: 30 * 24 * 60 * 60 * 1000 });
}

export function clearSupabaseSession(res: express.Response) {
  const common = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/' };
  res.clearCookie('netra_sb_access', common); res.clearCookie('netra_sb_refresh', common);
}

export function publicStorageUrl(path: string) {
  const { url } = supabaseConfig();
  return `${url}/storage/v1/object/public/plantation-gallery/${path.split('/').map(encodeURIComponent).join('/')}`;
}
