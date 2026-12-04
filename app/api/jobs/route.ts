import { createClient } from '../../../lib/supabase/server';
import { channelIdFromUrl } from '../../../lib/products/channel-scope';

export const runtime = 'nodejs';

function isMissingSarvamJobIdColumn(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const value = error as { code?: unknown; message?: unknown };
  return value.code === '42703'
    || value.code === 'PGRST204'
    || (typeof value.message === 'string' && /sarvam_job_id.*(does not exist|schema cache)|column .*sarvam_job_id/i.test(value.message));
}

export async function GET(request: Request) {
  try {
    const channelId = channelIdFromUrl(new URL(request.url));
    if (!channelId) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in to view your project history.' }, { status: 401 });
    const jobFields = 'id, user_id, channel_id, run_id, sarvam_job_id, project_name, original_name, source_language, target_language, video_type, status, workflow_mode, workflow_stage, voice_review_completed, transcript_review_completed, user_reviewed, issue_count, error_message, folder_id, original_blob_url, original_b2_key, dubbed_blob_url, dubbed_b2_key, created_at, updated_at';
    const legacyJobFields = 'id, user_id, channel_id, run_id, project_name, original_name, source_language, target_language, video_type, status, workflow_mode, workflow_stage, voice_review_completed, transcript_review_completed, user_reviewed, issue_count, error_message, folder_id, original_blob_url, original_b2_key, dubbed_blob_url, dubbed_b2_key, created_at, updated_at';
    const [sharedFoldersResult, initialOwnedResult] = await Promise.all([
      supabase.from('qa_folders').select('id').eq('is_shared', true).eq('channel_id', channelId),
      supabase.from('qa_jobs').select(jobFields).eq('user_id', user.id).eq('channel_id', channelId).order('created_at', { ascending: false }).limit(100),
    ]);
    if (sharedFoldersResult.error) throw sharedFoldersResult.error;
    let activeJobFields = jobFields;
    let ownedJobs: Record<string, any>[] = [];
    if (initialOwnedResult.error && isMissingSarvamJobIdColumn(initialOwnedResult.error)) {
      console.warn('[api/jobs] sarvam_job_id is not available yet; loading history without Studio links until the database migration is applied.');
      activeJobFields = legacyJobFields;
      const fallbackResult = await supabase.from('qa_jobs').select(legacyJobFields).eq('user_id', user.id).eq('channel_id', channelId).order('created_at', { ascending: false }).limit(100);
      if (fallbackResult.error) throw fallbackResult.error;
      ownedJobs = fallbackResult.data || [];
    } else if (initialOwnedResult.error) {
      throw initialOwnedResult.error;
    } else {
      ownedJobs = initialOwnedResult.data || [];
    }
    const sharedFolderIds = (sharedFoldersResult.data || []).map(folder => folder.id);
    const sharedJobs: Record<string, any>[] = [];
    if (sharedFolderIds.length) {
      const sharedJobsResult = await supabase.from('qa_jobs').select(activeJobFields).in('folder_id', sharedFolderIds).eq('channel_id', channelId).neq('user_id', user.id).order('created_at', { ascending: false });
      if (sharedJobsResult.error) throw sharedJobsResult.error;
      sharedJobs.push(...(sharedJobsResult.data || []));
    }
    const data = [...ownedJobs, ...sharedJobs].sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));
    return Response.json({ jobs: data.map(({ original_blob_url, original_b2_key, dubbed_blob_url, dubbed_b2_key, user_id, ...job }) => ({
      ...job,
      sarvam_job_id: user_id === user.id ? job.sarvam_job_id : null,
      read_only: user_id !== user.id,
      original_video_url: original_b2_key
        ? `/api/jobs/${encodeURIComponent(job.id)}/b2/media?track=source&channelId=${encodeURIComponent(channelId)}`
        : original_blob_url ? `/api/jobs/media?runId=${encodeURIComponent(job.id)}&url=${encodeURIComponent(original_blob_url)}&channelId=${encodeURIComponent(channelId)}` : null,
      dubbed_available: Boolean(dubbed_blob_url || dubbed_b2_key),
    })), userEmail: user.email || '', emailNotificationsEnabled: Boolean(process.env.GMAIL_USER?.trim() && process.env.GMAIL_APP_PASSWORD?.trim() && user.email) }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not load project history.';
    return Response.json({ error: message }, { status: 500 });
  }
}
