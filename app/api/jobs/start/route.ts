import { start } from 'workflow/api';
import { generateAndReview } from '../../../../services/dubbing-workflow';
import { createClient } from '../../../../lib/supabase/server';
import { isChannelId } from '../../../../features/products/registry';
import { getB2Client, getB2Config } from '../../../../lib/b2/client';
import { isChannelB2Key } from '../../../../lib/b2/job-paths';

export const runtime = 'nodejs';
export const maxDuration = 60;
const TARGET_LANGUAGES = new Set(['English', 'Hindi', 'Tamil', 'Telugu', 'Gujarati', 'Kannada', 'Bengali', 'Marathi', 'Punjabi', 'Malayalam', 'Odia', 'Assamese']);
const SOURCE_LANGUAGES = new Set([
  ...TARGET_LANGUAGES, 'Auto-detect', 'Bodo', 'Dogri', 'Kashmiri', 'Konkani', 'Maithili', 'Manipuri',
  'Nepali', 'Sanskrit', 'Santali', 'Sindhi', 'Urdu', 'Arabic', 'Chinese (Mandarin)', 'Dutch', 'French',
  'German', 'Indonesian', 'Italian', 'Japanese', 'Korean', 'Polish', 'Portuguese', 'Russian', 'Spanish',
  'Turkish', 'Vietnamese',
]);

export async function POST(request: Request) {
  try {
    try { getB2Config(); getB2Client(); } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : 'Configure Backblaze B2 before starting a background job.' }, { status: 503 });
    }
    if (!process.env.SARVAM_API_KEY || !process.env.GEMINI_API_KEY) return Response.json({ error: 'Add SARVAM_API_KEY and GEMINI_API_KEY to the Vercel project environment variables.' }, { status: 503 });
    if (!(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)) return Response.json({ error: 'Add SUPABASE_SECRET_KEY so the background job can save its final status to your history.' }, { status: 503 });
    if (!process.env.WORKFLOW_INTERNAL_TOKEN) return Response.json({ error: 'Add WORKFLOW_INTERNAL_TOKEN so the background workflow can securely call the QA API.' }, { status: 503 });
    const body = await request.json();
    const originalB2Key = String(body.originalB2Key || '');
    const channelId = body.channelId;
    const sourceLanguage = String(body.sourceLanguage || '');
    const rawTargetLanguages: unknown[] = Array.isArray(body.targetLanguages) ? body.targetLanguages : [body.targetLanguage];
    const targetLanguages = rawTargetLanguages.map((language: unknown) => typeof language === 'string' ? language.trim() : '');
    const videoType = body.videoType;
    const numSpeakers = Number(body.numSpeakers);
    const originalName = String(body.originalName || 'source.mp4').slice(0, 180);
    const projectName = String(body.projectName || originalName.replace(/\.[^.]+$/, '')).slice(0, 120);
    if (!isChannelId(channelId)) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    if (!originalB2Key) return Response.json({ error: 'Upload the original video to your private B2 workspace before starting the job.' }, { status: 400 });
    if (!SOURCE_LANGUAGES.has(sourceLanguage) || !targetLanguages.length || targetLanguages.length > 12
      || targetLanguages.some(language => !TARGET_LANGUAGES.has(language) || (sourceLanguage !== 'Auto-detect' && language === sourceLanguage))
      || new Set(targetLanguages).size !== targetLanguages.length) {
      return Response.json({ error: 'Choose one to twelve unique supported target languages, each different from the source language.' }, { status: 400 });
    }
    if (videoType !== 'short' && videoType !== 'long') return Response.json({ error: 'Choose Short-form or Long-form for this job.' }, { status: 400 });
    if (!Number.isSafeInteger(numSpeakers) || numSpeakers < 1) return Response.json({ error: 'Enter a whole number of speakers (at least 1).'}, { status: 400 });
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in before starting a dubbing job.' }, { status: 401 });
    if (!isChannelB2Key(originalB2Key, user.id, channelId)) return Response.json({ error: 'The source upload does not belong to this channel.' }, { status: 403 });
    const folderId = body.folderId == null ? null : String(body.folderId);
    if (folderId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(folderId)) return Response.json({ error: 'Choose a valid folder.' }, { status: 400 });
    if (folderId) {
      const { data: folder, error: folderError } = await supabase.from('qa_folders').select('id, user_id, is_shared, video_type').eq('id', folderId).eq('channel_id', channelId).maybeSingle();
      if (folderError) throw folderError;
      if (!folder || (folder.user_id !== user.id && !folder.is_shared)) return Response.json({ error: 'That folder is not available to your account.' }, { status: 404 });
      if (folder.video_type !== videoType) return Response.json({ error: 'Choose a folder that matches this video format.' }, { status: 400 });
    }
    const rows = targetLanguages.map(targetLanguage => ({
      user_id: user.id,
      channel_id: channelId,
      folder_id: folderId,
      video_type: videoType,
      project_name: `${sourceLanguage} to ${targetLanguage}`.slice(0, 120),
      original_name: originalName,
      source_language: sourceLanguage,
      target_language: targetLanguage,
      original_b2_key: originalB2Key,
      status: 'queued',
      workflow_mode: 'sarvam',
      workflow_stage: 'uploaded',
    }));
    const { data: jobs, error: insertError } = await supabase.from('qa_jobs').insert(rows).select('id, target_language, project_name');
    if (insertError || !jobs || jobs.length !== targetLanguages.length) throw insertError || new Error('Could not save each target-language job to your history.');
    const workflowJobs = jobs.map(job => ({ targetLanguage: job.target_language, projectName: job.project_name, dbJobId: job.id }));
    let run;
    try {
      run = await start(generateAndReview, [{ originalB2Key, originalName, sourceLanguage, targetLanguages, jobs: workflowJobs, numSpeakers, projectName, channelId, folderId, userId: user.id, notificationEmail: user.email || '' }]);
    } catch (error) {
      await supabase.from('qa_jobs').update({ status: 'failed', error_message: error instanceof Error ? error.message : 'Could not start workflow.' }).in('id', jobs.map(job => job.id)).eq('channel_id', channelId);
      throw error;
    }
    const { error: runUpdateError } = await supabase.from('qa_jobs').update({ run_id: run.runId, status: 'running' }).in('id', jobs.map(job => job.id)).eq('channel_id', channelId);
    if (runUpdateError) throw runUpdateError;
    return Response.json({
      runId: run.runId,
      projects: workflowJobs.map(job => ({ jobId: job.dbJobId, targetLanguage: job.targetLanguage, projectName: job.projectName })),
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
