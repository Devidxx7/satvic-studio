import { get } from '@vercel/blob';
import { createClient } from '../../../../lib/supabase/server';
import { channelIdFromUrl } from '../../../../lib/products/channel-scope';
import { logMediaDelivery } from '../../../../lib/observability/resource-events';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(request: Request) {
  const requestStartedAt = Date.now();
  const params = new URL(request.url).searchParams;
  const channelId = channelIdFromUrl(new URL(request.url));
  if (!channelId) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
  const url = params.get('url') || '';
  const runId = params.get('runId') || '';
  if (!/^https:\/\/.+\.blob\.vercel-storage\.com\//.test(url)) return Response.json({ error: 'Invalid media URL.' }, { status: 400 });
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in to view this media.' }, { status: 401 });
    const jobLookup = supabase.from('qa_jobs').select('original_blob_url,dubbed_blob_url').eq('channel_id', channelId);
    const { data: job } = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runId)
      ? await jobLookup.eq('id', runId).maybeSingle()
      : await jobLookup.eq('run_id', runId).maybeSingle();
    if (!job || ![job.original_blob_url, job.dubbed_blob_url].includes(url)) return Response.json({ error: 'This media is not available to your account.' }, { status: 404 });
    // Native video seeking uses byte-range requests. Forward the browser's
    // Range header to Blob so seeking reads only the requested part of a file.
    const range = request.headers.get('range');
    const result = await get(url, {
      access: 'private',
      headers: range ? { range } : undefined,
    });
    if (!result) return Response.json({ error: 'This video may have expired after the 24-hour media retention period.' }, { status: 404 });
    const headers = new Headers({
      'content-type': result.blob.contentType || 'application/octet-stream',
      'cache-control': 'private, max-age=60',
      'accept-ranges': result.headers.get('accept-ranges') || 'bytes',
      'x-content-type-options': 'nosniff',
    });
    for (const name of ['content-length', 'content-range', 'etag', 'last-modified']) {
      const value = result.headers.get(name);
      if (value) headers.set(name, value);
    }
    const isPartial = Boolean(range && result.headers.get('content-range'));
    const status = isPartial ? 206 : 200;
    logMediaDelivery({
      storage: 'vercel_blob',
      status,
      responseBytes: Number(headers.get('content-length')) || 0,
      rangeRequested: Boolean(range),
      timeToFirstByteMs: Date.now() - requestStartedAt,
    });
    return new Response(result.stream, { status, headers });
  } catch {
    logMediaDelivery({
      storage: 'vercel_blob',
      status: 502,
      responseBytes: 0,
      rangeRequested: Boolean(request.headers.get('range')),
      timeToFirstByteMs: Date.now() - requestStartedAt,
    });
    return Response.json({ error: 'Could not read this private media file.' }, { status: 502 });
  }
}
