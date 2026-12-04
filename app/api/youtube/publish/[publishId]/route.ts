import { createAdminClient } from '../../../../../lib/supabase/admin';
import { createClient } from '../../../../../lib/supabase/server';
import { channelIdFromUrl } from '../../../../../lib/products/channel-scope';
import { callYoutubeWorker } from '../../../../../lib/youtube/worker';

export const runtime = 'nodejs';

export async function GET(request: Request, { params }: { params: Promise<{ publishId: string }> }) {
  try {
    const channelId = channelIdFromUrl(new URL(request.url));
    const { publishId } = await params;
    if (!channelId || !/^[0-9a-f-]{36}$/i.test(publishId)) return Response.json({ error: 'Invalid YouTube publish request.' }, { status: 400 });
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in to view publishing status.' }, { status: 401 });
    const admin = createAdminClient();
    const { data: run, error } = await admin.from('youtube_publish_runs')
      .select('id,user_id,channel_id,status,progress,results,error_message')
      .eq('id', publishId)
      .eq('user_id', user.id)
      .eq('channel_id', channelId)
      .maybeSingle();
    if (error) throw error;
    if (!run) return Response.json({ error: 'This publish request is not available to your account.' }, { status: 404 });
    if (['completed', 'partial', 'failed'].includes(run.status)) return Response.json(run, { headers: { 'cache-control': 'no-store' } });

    const workerResult = await callYoutubeWorker(`/publish/${encodeURIComponent(publishId)}`);
    const status = ['queued', 'running', 'completed', 'partial', 'failed'].includes(workerResult.status) ? workerResult.status : 'failed';
    const progress = Number.isInteger(workerResult.progress) ? Math.min(100, Math.max(0, workerResult.progress)) : 0;
    const results = Array.isArray(workerResult.results) ? workerResult.results : [];
    const errorMessage = typeof workerResult.error === 'string' ? workerResult.error : null;
    const { error: updateError } = await admin.from('youtube_publish_runs')
      .update({ status, progress, results, error_message: errorMessage, updated_at: new Date().toISOString() })
      .eq('id', publishId)
      .eq('user_id', user.id);
    if (updateError) throw updateError;
    return Response.json({ ...run, status, progress, results, error_message: errorMessage }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not load YouTube publishing status.';
    console.error(`[api/youtube/publish/status] ${message}`);
    return Response.json({ error: message }, { status: 502 });
  }
}
