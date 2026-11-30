import { getRun, start } from 'workflow/api';
import { get, put } from '@vercel/blob';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { createClient } from '../../../../../lib/supabase/server';
import { retryQualityReview } from '../../../../../services/dubbing-workflow';
import { recoverSavedDubForJob } from '../../../../../lib/jobs/recover-saved-dub';
import { getB2Client, getB2Config } from '../../../../../lib/b2/client';
import { channelIdFromUrl, channelJobPath } from '../../../../../lib/products/channel-scope';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  try {
    const channelId = channelIdFromUrl(new URL(request.url));
    if (!channelId) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    const { runId } = await params;
    if (!/^[\w-]{8,160}$/.test(runId)) return Response.json({ error: 'Invalid project ID.' }, { status: 400 });
    if (!process.env.BLOB_READ_WRITE_TOKEN || !process.env.GEMINI_API_KEY || !(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY) || !process.env.WORKFLOW_INTERNAL_TOKEN) {
      return Response.json({ error: 'QA retry is not configured on this deployment.' }, { status: 503 });
    }
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in before retrying QA.' }, { status: 401 });
    const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runId);
    const lookup = supabase.from('qa_jobs').select('id,run_id,channel_id,folder_id,project_name,original_name,source_language,target_language,original_blob_url,original_b2_key,dubbed_blob_url,report_blob_url,status,error_message,updated_at').eq('user_id', user.id).eq('channel_id', channelId);
    const { data: job, error: lookupError } = byId ? await lookup.eq('id', runId).maybeSingle() : await lookup.eq('run_id', runId).maybeSingle();
    if (lookupError) throw lookupError;
    if (!job) return Response.json({ error: 'This project was not found in your account.' }, { status: 404 });
    const retryingIncompleteReview = job.status === 'completed' && job.error_message?.startsWith('QA review incomplete:');
    const rerunningCompletedReview = job.status === 'completed' && Boolean(job.report_blob_url);
    if (job.status !== 'failed' && !retryingIncompleteReview && !rerunningCompletedReview) return Response.json({ error: 'Only completed, failed, or incomplete QA projects can retry review.' }, { status: 409 });
    let dubbedBlobUrl = job.dubbed_blob_url as string | null;
    if (!dubbedBlobUrl && job.run_id) {
      try {
        const previousRun = getRun(job.run_id);
        if (await previousRun.exists && await previousRun.status === 'completed') {
          const result = await previousRun.returnValue as Record<string, any>;
          const returnedUrl = typeof result?.dubbedBlobUrl === 'string' ? result.dubbedBlobUrl : null;
          if (returnedUrl && /^https:\/\/.+\.blob\.vercel-storage\.com\//.test(returnedUrl)) {
            dubbedBlobUrl = returnedUrl;
            await supabase.from('qa_jobs').update({ dubbed_blob_url: returnedUrl }).eq('id', job.id).eq('user_id', user.id).eq('channel_id', channelId);
          }
        }
      } catch { /* Return a clear response if the previous workflow output has expired. */ }
    }
    if (!dubbedBlobUrl && process.env.BLOB_READ_WRITE_TOKEN) {
      dubbedBlobUrl = await recoverSavedDubForJob({ userId: user.id, channelId, jobId: job.id, originalBlobUrl: job.original_blob_url, updatedAt: job.updated_at });
      if (dubbedBlobUrl) await supabase.from('qa_jobs').update({ dubbed_blob_url: dubbedBlobUrl }).eq('id', job.id).eq('user_id', user.id).eq('channel_id', channelId);
    }
    if (!dubbedBlobUrl) return Response.json({ error: 'The saved dub could not be recovered for this older job. No new Sarvam dub was started.' }, { status: 409 });
    let originalBlobUrl = job.original_blob_url as string | null;
    if (originalBlobUrl) {
      try {
        const source = await get(originalBlobUrl, { access: 'private' });
        if (!source || source.statusCode !== 200 || !source.blob.size || !source.stream) {
          originalBlobUrl = null;
        } else {
          const reader = source.stream.getReader();
          let hasBytes = false;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value?.byteLength) {
                hasBytes = true;
                break;
              }
            }
          } finally {
            await reader.cancel().catch(() => undefined);
            reader.releaseLock();
          }
          if (!hasBytes) originalBlobUrl = null;
        }
      } catch (error) {
        console.warn(`[api/jobs/retry] Could not access the saved source video for job ${job.id}.`, error);
        originalBlobUrl = null;
      }
    }
    if (!originalBlobUrl && job.original_b2_key) {
      const archivedSource = await getB2Client().send(new GetObjectCommand({
        Bucket: getB2Config().bucket,
        Key: job.original_b2_key,
      }));
      if (!archivedSource.Body || archivedSource.ContentLength === 0) {
        return Response.json({ error: 'The archived original video is empty or unavailable. Upload the original video again before retrying QA.' }, { status: 409 });
      }
      const sourceExtension = job.original_name.match(/\.[a-z\d]{1,8}$/i)?.[0] || '.mp4';
      const restoredSource = await put(
        channelJobPath(user.id, channelId, `${job.id}-source-retry${sourceExtension}`),
        archivedSource.Body.transformToWebStream(),
        { access: 'private', contentType: archivedSource.ContentType || 'video/mp4', addRandomSuffix: true, multipart: true },
      );
      originalBlobUrl = restoredSource.url;
      const { error: restoreError } = await supabase.from('qa_jobs')
        .update({ original_blob_url: originalBlobUrl, updated_at: new Date().toISOString() })
        .eq('id', job.id)
        .eq('user_id', user.id)
        .eq('channel_id', channelId);
      if (restoreError) throw new Error(`The original video was restored, but its retry link could not be saved: ${restoreError.message}`);
    }
    if (!originalBlobUrl) {
      return Response.json({ error: 'The original video is no longer available in storage. Upload the original video again before retrying QA.' }, { status: 409 });
    }

    const claim = supabase.from('qa_jobs').update({ status: 'queued', workflow_stage: 'transcripts_complete', voice_review_completed: false, transcript_review_completed: false, error_message: null }).eq('id', job.id).eq('user_id', user.id).eq('channel_id', channelId).eq('status', job.status).not('dubbed_blob_url', 'is', null).select('id').maybeSingle();
    const { data: claimed, error: claimError } = await claim;
    if (claimError) throw claimError;
    if (!claimed) return Response.json({ error: 'This project is already being retried. Refresh the project in a moment.' }, { status: 409 });

    const input = {
      channelId,
      folderId: job.folder_id,
      originalBlobUrl,
      dubbedBlobUrl,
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
