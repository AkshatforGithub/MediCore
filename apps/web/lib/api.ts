import { getSession } from './session';

// On Vercel the API is served from the same origin as the web app.
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? (process.env.NEXT_PUBLIC_VERCEL_ENV ? '' : 'http://localhost:4000');

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: { path: string; message: string }[]) {
    super(message);
  }
}

function headers(extra?: Record<string, string>): Record<string, string> {
  const s = getSession();
  return { 'content-type': 'application/json', ...(s ? { 'x-user-id': String(s.id) } : {}), ...extra };
}

async function handle<T>(res: Response): Promise<T> {
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const e = body.error ?? {};
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? 'Request failed', e.details);
  }
  return body as T;
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: init.method ?? 'GET',
      headers: headers(init.headers),
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check that the API is running.');
  }
  return handle<T>(res);
}

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Reads a Server-Sent Events stream, calling onEvent for each event until done or aborted. */
export async function stream(path: string, signal: AbortSignal, onEvent: (event: string, data: Record<string, unknown>) => void) {
  const res = await fetch(`${API_URL}${path}`, { method: 'POST', headers: headers(), signal });
  if (!res.ok || !res.body) return handle(res);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = /event: (.*)/.exec(block)?.[1];
      const data = /data: (.*)/.exec(block)?.[1];
      if (ev && data) onEvent(ev, JSON.parse(data));
    }
  }
}
