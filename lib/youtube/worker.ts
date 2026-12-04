export function youtubeWorkerUrl(path: string) {
  const baseUrl = process.env.YOUTUBE_WORKER_URL?.trim().replace(/\/+$/, '');
  const token = process.env.YOUTUBE_WORKER_TOKEN?.trim();
  if (!baseUrl || !token) throw new Error('YouTube publishing is not configured. Set YOUTUBE_WORKER_URL and YOUTUBE_WORKER_TOKEN for the self-hosted worker.');
  const parsed = new URL(baseUrl);
  if ((process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error('YOUTUBE_WORKER_URL must be an HTTPS URL without embedded credentials in production.');
  }
  return { url: `${baseUrl}${path}`, token };
}

export async function callYoutubeWorker(path: string, init?: RequestInit) {
  const { url, token } = youtubeWorkerUrl(path);
  const headers = new Headers(init?.headers);
  headers.set('authorization', `Bearer ${token}`);
  if (init?.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const response = await fetch(url, {
    ...init,
    headers,
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof body.error === 'string' ? body.error : `YouTube worker returned HTTP ${response.status}.`;
    throw new Error(message);
  }
  return body as Record<string, any>;
}
