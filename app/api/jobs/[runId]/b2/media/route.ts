import { GetObjectCommand } from '@aws-sdk/client-s3';
import { createClient } from '../../../../../../lib/supabase/server';
import { getB2Client, getB2Config } from '../../../../../../lib/b2/client';
import { isChannelB2Key } from '../../../../../../lib/b2/job-paths';
import { channelIdFromUrl } from '../../../../../../lib/products/channel-scope';
import { logMediaDelivery } from '../../../../../../lib/observability/resource-events';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function GET(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  const requestStartedAt = Date.now();
  try {
    const { runId } = await params;
    const requestUrl = new URL(request.url);
    const channelId = channelIdFromUrl(requestUrl);
    const track = requestUrl.searchParams.get('track');
    if (!channelId || !/^[\w-]{8,160}$/.test(runId) || (track !== 'source' && track !== 'dub')) return Response.json({ error: 'Invalid B2 media request.' }, { status: 400 });
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in to view this media.' }, { status: 401 });
    const lookup = supabase.from('qa_jobs').select('id,user_id,folder_id,run_id,original_b2_key,dubbed_b2_key').eq('channel_id', channelId);
    const { data: job, error } = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runId)
      ? await lookup.eq('id', runId).maybeSingle()
      : await lookup.eq('run_id', runId).maybeSingle();
    if (error) throw error;
    if (!job) return Response.json({ error: 'This job is not available to your account.' }, { status: 404 });
    if (job.user_id !== user.id) {
      if (!job.folder_id) return Response.json({ error: 'This job is not available to your account.' }, { status: 404 });
      const { data: sharedFolder, error: folderError } = await supabase.from('qa_folders')
        .select('id')
        .eq('id', job.folder_id)
        .eq('channel_id', channelId)
        .eq('is_shared', true)
        .maybeSingle();
      if (folderError) throw folderError;
      if (!sharedFolder) return Response.json({ error: 'This job is not available to your account.' }, { status: 404 });
    }
    const key = track === 'source' ? job.original_b2_key : job.dubbed_b2_key;
    if (!key) return Response.json({ error: 'This video is not archived in Backblaze B2.' }, { status: 404 });
    if (!isChannelB2Key(key, job.user_id, channelId)) return Response.json({ error: 'The saved B2 media key is outside this channel workspace.' }, { status: 403 });
    const config = getB2Config();
    const range = request.headers.get('range') || undefined;
    const media = await getB2Client().send(new GetObjectCommand({ Bucket: config.bucket, Key: key, Range: range }));
    if (!media.Body) return Response.json({ error: 'Backblaze B2 returned an empty media object.' }, { status: 502 });
    const headers = new Headers({ 'content-type': media.ContentType || 'video/mp4', 'cache-control': 'private, max-age=60', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes' });
    if (media.ContentLength !== undefined) headers.set('content-length', String(media.ContentLength));
    if (media.ContentRange) headers.set('content-range', media.ContentRange);
    const status = range ? 206 : 200;
    logMediaDelivery({
      storage: 'backblaze_b2',
      status,
      responseBytes: media.ContentLength || 0,
      rangeRequested: Boolean(range),
      timeToFirstByteMs: Date.now() - requestStartedAt,
    });
    return new Response(media.Body.transformToWebStream(), { status, headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not stream media from Backblaze B2.';
    logMediaDelivery({
      storage: 'backblaze_b2',
      status: 502,
      responseBytes: 0,
      rangeRequested: Boolean(request.headers.get('range')),
      timeToFirstByteMs: Date.now() - requestStartedAt,
    });
    console.error(`[api/jobs/b2/media] ${message}`);
    return Response.json({ error: message }, { status: 502 });
  }
}
