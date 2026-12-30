import { loadSession } from './authStore';

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface ApiOptions extends RequestInit {
  auth?: boolean;
  timeoutMs?: number;
}

/** JSON API request. Adds the stored bearer session unless auth is false. */
export async function apiFetch<T = any>(path: string, options: ApiOptions = {}): Promise<T> {
  const { auth = true, timeoutMs = 45_000, headers, ...rest } = options;
  const session = loadSession();
  const finalHeaders: Record<string, string> = { Accept: 'application/json', ...(headers as Record<string, string> | undefined) };
  if (auth && session?.token) finalHeaders.Authorization = `Bearer ${session.token}`;
  if (rest.body && !(rest.body instanceof FormData) && !finalHeaders['Content-Type']) finalHeaders['Content-Type'] = 'application/json';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(path, { ...rest, headers: finalHeaders, signal: controller.signal });
  } catch (err: any) {
    clearTimeout(timer);
    if (err?.name === 'AbortError') throw new ApiError(0, 'TIMEOUT', 'The server took too long to answer. Check your connection and try again.');
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check your internet connection.');
  }
  clearTimeout(timer);

  const contentType = res.headers.get('content-type') || '';
  let body: any = null;
  if (contentType.includes('application/json')) {
    try {
      body = await res.json();
    } catch {
      body = null;
    }
  } else if (options.method !== 'GET' || res.ok) {
    try {
      body = await res.text();
    } catch {
      body = null;
    }
  }

  if (!res.ok) {
    const code = body?.code || `HTTP_${res.status}`;
    const message = body?.error || `The request failed (${res.status}).`;
    if (res.status === 401 && auth && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('oj:unauthorized', { detail: { code } }));
    }
    throw new ApiError(res.status, code, message, body?.details);
  }
  return body as T;
}

/** Download a binary endpoint and return a Blob. */
export async function apiDownload(path: string): Promise<Blob> {
  const session = loadSession();
  const res = await fetch(path, { headers: session?.token ? { Authorization: `Bearer ${session.token}` } : {} });
  if (!res.ok) {
    let message = `Download failed (${res.status}).`;
    try {
      const body = await res.json();
      message = body?.error || message;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, 'DOWNLOAD_FAILED', message);
  }
  return res.blob();
}
