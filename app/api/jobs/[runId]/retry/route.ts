import { start } from 'workflow/api';
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import { createClient } from '../../../../../lib/supabase/server';
import { retryQualityReview } from '../../../../../services/dubbing-workflow';
import { getB2Client, getB2Config } from '../../../../../lib/b2/client';
import { channelIdFromUrl } from '../../../../../lib/products/channel-scope';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  try {
    const channelId = channelIdFromUrl(new URL(request.url));
    if (!channelId) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    const { runId } = await params;
    if (!/^[\w-]{8,160}$/.test(runId)) return Response.json({ error: 'Invalid project ID.' }, { status: 400 });
    if (!process.env.GEMINI_API_KEY || !(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY) || !process.env.WORKFLOW_INTERNAL_TOKEN) {
      return Response.json({ error: 'QA retry is not configured on this deployment.' }, { status: 503 });
    }
    getB2Config();
    getB2Client();
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in before retrying QA.' }, { status: 401 });
    const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runId);
    const lookup = supabase.from('qa_jobs').select('id,run_id,channel_id,folder_id,project_name,original_name,source_language,target_language,original_blob_url,original_b2_key,dubbed_blob_url,dubbed_b2_key,report_blob_url,report_b2_key,status,error_message,updated_at').eq('user_id', user.id).eq('channel_id', channelId);
    const { data: job, error: lookupError } = byId ? await lookup.eq('id', runId).maybeSingle() : await lookup.eq('run_id', runId).maybeSingle();
    if (lookupError) throw lookupError;
    if (!job) return Response.json({ error: 'This project was not found in your account.' }, { status: 404 });
    const retryingIncompleteReview = job.status === 'completed' && job.error_message?.startsWith('QA review incomplete:');
    const rerunningCompletedReview = job.status === 'completed' && Boolean(job.report_blob_url || job.report_b2_key);
    if (job.status !== 'failed' && !retryingIncompleteReview && !rerunningCompletedReview) return Response.json({ error: 'Only completed, failed, or incomplete QA projects can retry review.' }, { status: 409 });
    const originalB2Key = job.original_b2_key as string | null;
    const dubbedB2Key = job.dubbed_b2_key as string | null;
    if (!originalB2Key || !dubbedB2Key) return Response.json({ error: 'The saved source or dub is not in Backblaze B2. Upload the source and dub again before retrying QA.' }, { status: 409 });
    const bucket = getB2Config().bucket;
    await Promise.all([originalB2Key, dubbedB2Key].map(async Key => {
      const result = await getB2Client().send(new HeadObjectCommand({ Bucket: bucket, Key }));
      if (!result.ContentLength) throw new Error(`Saved media ${Key} is empty in Backblaze B2.`);
    }));

    const claim = supabase.from('qa_jobs').update({ status: 'queued', workflow_stage: 'transcripts_complete', voice_review_completed: false, transcript_review_completed: false, error_message: null }).eq('id', job.id).eq('user_id', user.id).eq('channel_id', channelId).eq('status', job.status).not('dubbed_b2_key', 'is', null).select('id').maybeSingle();
    const { data: claimed, error: claimError } = await claim;
    if (claimError) throw claimError;
    if (!claimed) return Response.json({ error: 'This project is already being retried. Refresh the project in a moment.' }, { status: 409 });

    const input = {
      channelId,
      folderId: job.folder_id,
      originalB2Key,
      dubbedB2Key,
      originalName: job.original_name || `${job.project_name}.mp4`,
      sourceLanguage: job.source_language,
      targetLanguage: job.target_language,
      projectName: job.project_name,
      dbJobId: job.id,
      userId: user.id,
      notificationEmail: user.email || '',
    };
    try {
      const run = await start(retryQualityReview, [input]);
      const { error: updateError } = await supabase.from('qa_jobs').update({ run_id: run.runId, status: 'running' }).eq('id', job.id).eq('user_id', user.id).eq('channel_id', channelId);
      if (updateError) throw updateError;
      return Response.json({ runId: run.runId, status: 'running', sarvamRetried: false }, { headers: { 'cache-control': 'no-store' } });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not start the QA retry.';
      await supabase.from('qa_jobs').update({ status: 'failed', error_message: message }).eq('id', job.id).eq('user_id', user.id).eq('channel_id', channelId);
      throw error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not retry QA.';
    console.error(`[api/jobs/retry] ${message}`);
    return Response.json({ error: message }, { status: 500 });
  }
}
