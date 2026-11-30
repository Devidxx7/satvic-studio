import { start } from 'workflow/api';
import { generateAndReview } from '../../../../services/dubbing-workflow';
import { createClient } from '../../../../lib/supabase/server';
import { isChannelId } from '../../../../features/products/registry';
import { isChannelJobBlobUrl } from '../../../../lib/products/channel-scope';

export const runtime = 'nodejs';
export const maxDuration = 60;
const LANGUAGES = new Set(['English', 'Hindi', 'Tamil', 'Telugu', 'Gujarati', 'Kannada', 'Bengali', 'Marathi', 'Punjabi', 'Malayalam', 'Odia', 'Assamese']);

export async function POST(request: Request) {
  try {
    if (!process.env.BLOB_READ_WRITE_TOKEN) return Response.json({ error: 'Connect a Vercel Blob store before starting a background job.' }, { status: 503 });
    if (!process.env.SARVAM_API_KEY || !process.env.GEMINI_API_KEY) return Response.json({ error: 'Add SARVAM_API_KEY and GEMINI_API_KEY to the Vercel project environment variables.' }, { status: 503 });
    if (!(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)) return Response.json({ error: 'Add SUPABASE_SECRET_KEY so the background job can save its final status to your history.' }, { status: 503 });
    if (!process.env.WORKFLOW_INTERNAL_TOKEN) return Response.json({ error: 'Add WORKFLOW_INTERNAL_TOKEN so the background workflow can securely call the QA API.' }, { status: 503 });
    const body = await request.json();
    const originalBlobUrl = String(body.originalBlobUrl || '');
    const channelId = body.channelId;
    const sourceLanguage = String(body.sourceLanguage || '');
    const targetLanguage = String(body.targetLanguage || '');
    const videoType = body.videoType;
    const numSpeakers = Number(body.numSpeakers);
    const originalName = String(body.originalName || 'source.mp4').slice(0, 180);
    const projectName = String(body.projectName || originalName.replace(/\.[^.]+$/, '')).slice(0, 120);
    if (!/^https:\/\/.+\.blob\.vercel-storage\.com\//.test(originalBlobUrl)) return Response.json({ error: 'Upload the original video to Blob storage before starting the job.' }, { status: 400 });
    if (!isChannelId(channelId)) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    if (!LANGUAGES.has(sourceLanguage) || !LANGUAGES.has(targetLanguage) || sourceLanguage === targetLanguage) return Response.json({ error: 'Choose a supported source and target language, and make sure they differ.' }, { status: 400 });
    if (videoType !== 'short' && videoType !== 'long') return Response.json({ error: 'Choose Short-form or Long-form for this job.' }, { status: 400 });
    if (!Number.isSafeInteger(numSpeakers) || numSpeakers < 1) return Response.json({ error: 'Enter a whole number of speakers (at least 1).'}, { status: 400 });
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in before starting a dubbing job.' }, { status: 401 });
    if (!isChannelJobBlobUrl(originalBlobUrl, user.id, channelId)) return Response.json({ error: 'The source upload does not belong to this channel.' }, { status: 403 });
    const folderId = body.folderId == null ? null : String(body.folderId);
    if (folderId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(folderId)) return Response.json({ error: 'Choose a valid folder.' }, { status: 400 });
    if (folderId) {
      const { data: folder, error: folderError } = await supabase.from('qa_folders').select('id, user_id, is_shared, video_type').eq('id', folderId).eq('channel_id', channelId).maybeSingle();
      if (folderError) throw folderError;
      if (!folder || (folder.user_id !== user.id && !folder.is_shared)) return Response.json({ error: 'That folder is not available to your account.' }, { status: 404 });
      if (folder.video_type !== videoType) return Response.json({ error: 'Choose a folder that matches this video format.' }, { status: 400 });
    }
    const { data: job, error: insertError } = await supabase.from('qa_jobs').insert({ user_id: user.id, channel_id: channelId, folder_id: folderId, video_type: videoType, project_name: projectName, original_name: originalName, source_language: sourceLanguage, target_language: targetLanguage, original_blob_url: originalBlobUrl, status: 'queued', workflow_mode: 'sarvam', workflow_stage: 'uploaded' }).select('id').single();
    if (insertError || !job) throw insertError || new Error('Could not save this job to your history.');
    let run;
    try {
      run = await start(generateAndReview, [{ originalBlobUrl, originalName, sourceLanguage, targetLanguage, numSpeakers, projectName, channelId, folderId, dbJobId: job.id, userId: user.id, notificationEmail: user.email || '' }]);
    } catch (error) {
      await supabase.from('qa_jobs').update({ status: 'failed', error_message: error instanceof Error ? error.message : 'Could not start workflow.' }).eq('id', job.id).eq('channel_id', channelId);
      throw error;
    }
    await supabase.from('qa_jobs').update({ run_id: run.runId, status: 'running' }).eq('id', job.id).eq('channel_id', channelId);
    return Response.json({
      runId: run.runId,
      status: 'running',
      runsOnVercel: Boolean(process.env.VERCEL),
      emailNotificationsEnabled: Boolean(process.env.GMAIL_USER?.trim() && process.env.GMAIL_APP_PASSWORD?.trim() && user.email),
      notificationEmail: user.email || '',
    }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not start the background dubbing job.';
    console.error(`[api/jobs/start] ${message}`);
    return Response.json({ error: message }, { status: 500 });
  }
}
