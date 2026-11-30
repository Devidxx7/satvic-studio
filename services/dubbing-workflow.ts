import { get, put } from '@vercel/blob';
import { sleep } from 'workflow';
import { createAdminClient } from '../lib/supabase/admin';
import { sendGmailJobEmail } from '../lib/email/gmail';
import { appUrl } from '../lib/app-url';
import { channelJobPath } from '../lib/products/channel-scope';
import type { ChannelId } from '../features/products/registry';

type JobInput = {
  channelId: ChannelId;
  folderId?: string | null;
  originalBlobUrl: string;
  originalName: string;
  sourceLanguage: string;
  targetLanguage: string;
  projectName: string;
  dbJobId: string;
  userId: string;
  notificationEmail: string;
};
type GeneratedJobInput = JobInput & { numSpeakers: number };

type Json = Record<string, any>;
const SARVAM = 'https://api.sarvam.ai/dubbing';

async function updateHistory(input: JobInput, values: Record<string, unknown>) {
  'use step';
  try {
    const admin = createAdminClient();
    const { error } = await admin.from('qa_jobs').update({ ...values, updated_at: new Date().toISOString() }).eq('id', input.dbJobId).eq('user_id', input.userId).eq('channel_id', input.channelId);
    if (error) console.error(`[dubbing-workflow] Could not update Supabase history: ${error.message}`);
  } catch (error) {
    console.error('[dubbing-workflow] Could not update Supabase history.', error);
  }
}

function appBaseUrl(): string {
  return appUrl();
}

function errorText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.message;
  if (value && typeof value === 'object') {
    const item = value as Json;
    const candidate = item.message ?? item.error?.message ?? item.error ?? item.detail ?? item;
    if (typeof candidate === 'string') return candidate;
    try { return JSON.stringify(candidate); } catch { /* use fallback below */ }
  }
  return 'The background job failed for an unknown reason.';
}

async function readResponse(response: Response): Promise<{ body: Json | null; text: string }> {
  const text = await response.text();
  try {
    const parsed: unknown = JSON.parse(text);
    return { body: parsed && typeof parsed === 'object' ? parsed as Json : null, text };
  } catch {
    return { body: null, text };
  }
}

async function sendJobEmail(input: JobInput, outcome: 'started' | 'completed' | 'failed', detail: string) {
  'use step';
  const studioUrl = new URL(`/dashboard/${input.channelId}`, appBaseUrl());
  if (input.folderId) studioUrl.searchParams.set('folderId', input.folderId);
  return sendGmailJobEmail({
    to: input.notificationEmail,
    outcome,
    projectName: input.projectName,
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    detail,
    appUrl: studioUrl.toString(),
  });
}

const lang: Record<string, string> = {
  English: 'en-IN', Hindi: 'hi-IN', Tamil: 'ta-IN', Telugu: 'te-IN', Gujarati: 'gu-IN',
  Kannada: 'kn-IN', Bengali: 'bn-IN', Marathi: 'mr-IN', Punjabi: 'pa-IN', Malayalam: 'ml-IN',
  Odia: 'or-IN', Assamese: 'as-IN',
};

async function startSarvam(input: GeneratedJobInput) {
  'use step';
  const key = process.env.SARVAM_API_KEY?.trim();
  if (!key) throw new Error('SARVAM_API_KEY is not configured in Vercel.');
  const blob = await get(input.originalBlobUrl, { access: 'private' });
  if (!blob) throw new Error('The uploaded source video could not be found in Blob storage.');
  const createdResponse = await fetch(`${SARVAM}/jobs`, {
    method: 'POST', headers: { 'api-subscription-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ src_lang: lang[input.sourceLanguage], target_langs: [lang[input.targetLanguage]], export_options: ['video', 'srt'], voice_cloning: true, num_speakers: input.numSpeakers, register: 'modern-colloquial', job_name: input.projectName.slice(0, 120) || input.originalName, editor_flow: false }),
  });
  const created = await createdResponse.json().catch(() => ({}));
  if (!createdResponse.ok) throw new Error(`Sarvam could not create the dubbing job (${createdResponse.status}): ${created.message || created.detail || 'Unknown error'}`);
  const jobId = created.data?.job_id;
  const uploadUrl = created.data?.upload_url;
  if (!jobId || !uploadUrl) throw new Error('Sarvam did not return a dubbing job and upload URL.');
  // Sarvam's signed storage URL rejects chunked transfer uploads with HTTP 501.
  // Buffering sets Content-Length, which the signed upload endpoint accepts.
  const originalBytes = new Uint8Array(await new Response(blob.stream).arrayBuffer());
  const upload = await fetch(uploadUrl, { method: 'PUT', body: originalBytes, headers: { 'content-type': blob.blob.contentType || 'application/octet-stream', 'x-ms-blob-type': 'BlockBlob' }, signal: AbortSignal.timeout(240_000) });
  if (!upload.ok) {
    const detail = (await upload.text().catch(() => '')).trim().slice(0, 700);
    throw new Error(`Uploading the original to Sarvam failed (${upload.status})${detail ? `: ${detail}` : `: ${upload.statusText || 'no provider detail'}`}.`);
  }
  const started = await fetch(`${SARVAM}/jobs/${encodeURIComponent(jobId)}/start`, { method: 'POST', headers: { 'api-subscription-key': key } });
  const startedBody = await started.json().catch(() => ({}));
  if (!started.ok) throw new Error(`Sarvam could not start dubbing (${started.status}): ${startedBody.message || startedBody.detail || 'Unknown error'}`);
  return { jobId };
}

async function checkSarvam(jobId: string) {
  'use step';
  const key = process.env.SARVAM_API_KEY?.trim();
  if (!key) throw new Error('SARVAM_API_KEY is not configured in Vercel.');
  const headers = { 'api-subscription-key': key };
  const response = await fetch(`${SARVAM}/jobs/${encodeURIComponent(jobId)}/live-status`, { headers, cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Sarvam status returned ${response.status}: ${body.message || body.detail || 'Unknown error'}`);
  const live = body.data || {};
  if (live.status === 'failed') throw new Error(live.error_message || 'Sarvam dubbing failed.');
  if (!['completed', 'partial_failure'].includes(live.status)) return { ready: false, progress: Number(live.progress) || 0, step: live.current_step_label || 'Sarvam is creating the dub' };
  const exportResponse = await fetch(`${SARVAM}/jobs/${encodeURIComponent(jobId)}/export-status?limit=100`, { headers, cache: 'no-store' });
  const exportBody = await exportResponse.json().catch(() => ({}));
  if (!exportResponse.ok) throw new Error(`Sarvam export status returned ${exportResponse.status}.`);
  const exports = exportBody.data?.exports || [];
  const video = exports.find((item: Json) => item.export_type === 'video' && item.status === 'completed' && !item.is_stale);
  const subtitles = exports.find((item: Json) => item.export_type === 'srt' && item.status === 'completed' && !item.is_stale);
  const failedVideo = exports.find((item: Json) => item.export_type === 'video' && item.status === 'failed');
  if (failedVideo) throw new Error(`Sarvam could not render the dubbed video: ${failedVideo.error_message || 'No export error detail was returned.'}`);
  const failedSrt = exports.find((item: Json) => item.export_type === 'srt' && item.status === 'failed');
  if (failedSrt) throw new Error(`Sarvam could not generate the dubbed SRT transcript: ${failedSrt.error_message || 'No export error detail was returned.'}`);
  const srtPending = exports.find((item: Json) => item.export_type === 'srt' && ['in_progress', 'queued', 'pending'].includes(String(item.status)));
  if (!subtitles) {
    if (!srtPending) {
      await fetch(`${SARVAM}/jobs/${encodeURIComponent(jobId)}/export`, {
        method: 'POST',
        headers: { 'api-subscription-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ export_type: 'srt' }),
      }).catch(() => null);
    }
    return { ready: false, progress: 92, step: 'Sarvam is preparing the dubbed SRT transcript export' };
  }
  return video?.download_url ? { ready: true, downloadUrl: video.download_url, subtitleDownloadUrl: subtitles.download_url, progress: 100, step: 'Dub and SRT transcript are ready; starting QA' } : { ready: false, progress: 90, step: 'Sarvam is rendering the dubbed video export' };
}

async function downloadSubtitle(downloadUrl: string | null) {
  'use step';
  if (!downloadUrl) return null;
  try {
    const response = await fetch(downloadUrl, { cache: 'no-store', signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`SRT download returned HTTP ${response.status}.`);
    const text = await response.text();
    if (!text.includes('-->') || text.length > 2_000_000) throw new Error('The downloaded dubbed SRT is empty or invalid.');
    return text;
  } catch (error) {
    console.error('[dubbing-workflow] Could not download a usable Sarvam SRT export.', error);
    return null;
  }
}

async function saveDub(downloadUrl: string, userId: string, channelId: ChannelId, jobId: string) {
  'use step';
  const response = await fetch(downloadUrl, { cache: 'no-store', signal: AbortSignal.timeout(240_000) });
  if (!response.ok || !response.body) throw new Error(`Downloading the Sarvam dub failed (${response.status}).`);
  const blob = await put(channelJobPath(userId, channelId, `${jobId}-dub.mp4`), response.body, { access: 'private', contentType: 'video/mp4', addRandomSuffix: true, multipart: true });
  return blob.url;
}

async function runQaAttempt(input: JobInput, dubbedBlobUrl: string, dubbedSubtitleSrt: string | null, reviewRunId?: string) {
  'use step';
  const appUrl = appBaseUrl();
  if (!appUrl) throw new Error('APP_BASE_URL is missing. Set it to your deployed Vercel URL so the workflow can start QA.');
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (process.env.WORKFLOW_INTERNAL_TOKEN) headers['x-workflow-internal'] = process.env.WORKFLOW_INTERNAL_TOKEN;
  if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) headers['x-vercel-protection-bypass'] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  let response: Response;
  try {
    response = await fetch(`${appUrl}/api/analyze`, {
      method: 'POST', headers,
      body: JSON.stringify({ originalBlobUrl: input.originalBlobUrl, dubbedBlobUrl, dubbedSubtitleSrt, generatedBySarvam: true, reviewOnly: Boolean(reviewRunId), reviewRunId, originalName: input.originalName, projectName: input.projectName, sourceLanguage: input.sourceLanguage, targetLanguage: input.targetLanguage, channelId: input.channelId, historyJobId: input.dbJobId, userId: input.userId, notificationEmail: input.notificationEmail }),
      signal: AbortSignal.timeout(285_000),
    });
  } catch (error) {
    const detail = errorText(error);
    const timedOut = /timeout|timed out|abort/i.test(detail);
    return { jobError: timedOut
      ? 'QA did not finish within Vercel’s request window. Your saved dub is safe. Retry resumes saved Gemini QA checkpoints; it will not create another dub.'
      : `Could not reach the QA API at ${appUrl}/api/analyze: ${detail}`, dubbedBlobUrl };
  }
  const { body, text } = await readResponse(response);
  if (!response.ok) {
    const detail = body ? errorText(body.error ?? body.message ?? body.detail ?? body) : text.trim().slice(0, 1200);
    const message = detail || response.statusText || 'No response details were returned.';
    // Long-running QA and upstream gateway timeouts are resumable: the API writes
    // a checkpoint after every provider job and audio chunk. Never retry other
    // HTTP failures here, since they usually indicate a real auth/config issue.
    if ([408, 429, 504].includes(response.status) || /request timed out|function execution timed out/i.test(message) || /QA checkpoint retry:/i.test(message)) {
      if (/Sarvam transcription job .+ is still processing/i.test(message)) {
        return { jobError: message, dubbedBlobUrl };
      }
      return { jobError: `QA did not finish within Vercel’s request window. Your saved dub is safe. The workflow will resume from the last saved QA checkpoint; it will not create another dub.`, dubbedBlobUrl };
    }
    return { jobError: `QA failed (HTTP ${response.status}): ${message}`, dubbedBlobUrl };
  }
  if (!body) {
    return { jobError: `QA returned HTTP ${response.status}, but the response was not JSON (${response.headers.get('content-type') || 'unknown content type'}): ${text.trim().slice(0, 1200) || 'empty response'}`, dubbedBlobUrl };
  }
  const reportBlobUrl = response.headers.get('x-satvic-report-blob-url');
  if (!reportBlobUrl || !/^https:\/\/.+\.blob\.vercel-storage\.com\//.test(reportBlobUrl)) {
    return { jobError: 'The QA API did not return a valid saved report URL.', dubbedBlobUrl };
  }
  const reviewComplete = body.reviewComplete === true;
  const reviewWarning = reviewComplete ? null : body.transcriptCrossCheckError || (Array.isArray(body.reviewCoverageWarnings) ? body.reviewCoverageWarnings.join(' ') : '') || 'The transcript cross-check or timing coverage did not complete.';
  return { reportBlobUrl, dubbedBlobUrl, issueCount: Array.isArray(body.findings) ? body.findings.length : 0, reviewComplete, voiceReviewComplete: body.audioReviewCompleted === true, transcriptReviewComplete: body.transcriptCrossCheckAvailable === true, reviewWarning };
}

async function runQa(input: JobInput, dubbedBlobUrl: string, dubbedSubtitleSrt: string | null, reviewRunId?: string) {
  // Timed-out QA resumes saved checkpoints; explicit reruns reuse stored transcripts without new Saaras jobs.
  const maxResumeAttempts = 40;
  for (let attempt = 1; attempt <= maxResumeAttempts; attempt += 1) {
    const result = await runQaAttempt(input, dubbedBlobUrl, dubbedSubtitleSrt, reviewRunId);
    if (!('jobError' in result) || typeof result.jobError !== 'string') return result;
    const canResumeSarvam = /Sarvam transcription job .+ is still processing/i.test(result.jobError);
    const canResumeCheckpoint = /QA did not finish within Vercel|QA reached Vercel|QA checkpoint retry:/i.test(result.jobError);
    if ((!canResumeSarvam && !canResumeCheckpoint) || attempt === maxResumeAttempts) return result;
    console.info(`[dubbing-workflow] job=${input.dbJobId} resuming saved QA checkpoint check=${attempt + 1}/${maxResumeAttempts}`);
    await sleep(canResumeSarvam ? '10s' : '20s');
  }
  return { jobError: reviewRunId
    ? 'QA could not finish after repeated checks. The saved dub and Saaras transcripts are safe; retry QA to resume review checkpoints without transcribing again.'
    : 'QA could not finish after repeated checks. The saved Sarvam dub is safe; retry QA to resume saved Saaras transcription and Gemini review checkpoints.', dubbedBlobUrl };
}

export async function generateAndReview(input: GeneratedJobInput) {
  'use workflow';
  const workflowStartedAt = Date.now();
  let phaseStartedAt = workflowStartedAt;
  let savedDubbedBlobUrl: string | null = null;
  const logPhase = (phase: string, metrics: Record<string, number> = {}) => {
    console.info(JSON.stringify({
      event: 'dubbing_workflow_phase',
      jobId: input.dbJobId,
      phase,
      durationMs: Date.now() - phaseStartedAt,
      ...metrics,
    }));
    phaseStartedAt = Date.now();
  };
  await updateHistory(input, { status: 'running', workflow_stage: 'uploaded' });
  try {
    const hostedOnVercel = Boolean(process.env.VERCEL);
    await sendJobEmail(input, 'started', hostedOnVercel
      ? 'Your video has been accepted and the background workflow has started on Vercel. Dubbing and QA are starting; you can close your browser or turn off your computer. We will email you again when it completes or fails.'
      : 'Your video has been accepted and the background workflow has started locally. Keep this computer and the local development server running until the job finishes.');
    phaseStartedAt = Date.now();
    await updateHistory(input, { workflow_stage: 'sending_to_sarvam' });
    const { jobId } = await startSarvam(input);
    await updateHistory(input, { workflow_stage: 'dubbing' });
    logPhase('sarvam-upload-and-start');
    await updateHistory(input, { sarvam_job_id: jobId });
    const deadline = Date.now() + 12 * 60 * 60 * 1000;
    let pollCount = 0;
    let current = { ready: false, progress: 0, step: 'Sarvam is creating the dub' } as Awaited<ReturnType<typeof checkSarvam>>;
    while (Date.now() < deadline) {
      await sleep(pollCount < 6 ? '5s' : '30s');
      current = await checkSarvam(jobId);
      pollCount += 1;
      if (current.ready && current.downloadUrl) break;
    }
    if (!current.ready || !current.downloadUrl) throw new Error('Sarvam has not finished the dubbing export within 12 hours.');
    logPhase('sarvam-dub-and-export', { statusChecks: pollCount });
    const [dubbedBlobUrl, dubbedSubtitleSrt] = await Promise.all([
      saveDub(current.downloadUrl, input.userId, input.channelId, input.dbJobId),
      downloadSubtitle('subtitleDownloadUrl' in current ? current.subtitleDownloadUrl || null : null),
    ]);
    savedDubbedBlobUrl = dubbedBlobUrl;
    await updateHistory(input, { dubbed_blob_url: dubbedBlobUrl, status: 'running', workflow_stage: 'dubbing_complete', error_message: null });
    logPhase('store-dub-video');
    const result = await runQa(input, dubbedBlobUrl, dubbedSubtitleSrt);
    logPhase('qa-and-report-storage');
    console.info(`[dubbing-workflow] job=${input.dbJobId} totalDurationMs=${Date.now() - workflowStartedAt}`);
    if ('jobError' in result && typeof result.jobError === 'string') {
      await updateHistory(input, { dubbed_blob_url: result.dubbedBlobUrl || savedDubbedBlobUrl, status: 'failed', error_message: result.jobError });
      await sendJobEmail(input, 'failed', result.jobError);
      return result;
    }
    await updateHistory(input, { dubbed_blob_url: result.dubbedBlobUrl, report_blob_url: result.reportBlobUrl, status: 'completed', workflow_stage: 'completed', voice_review_completed: result.voiceReviewComplete, transcript_review_completed: result.transcriptReviewComplete, issue_count: result.issueCount, error_message: result.reviewComplete ? null : `QA review incomplete: ${result.reviewWarning}` });
    await sendJobEmail(input, 'completed', result.reviewComplete ? 'The dubbed video and QA report are ready in Satvic Studio.' : `The audio review finished, but the transcript cross-check or coverage is incomplete: ${result.reviewWarning}`);
    return result;
  } catch (error) {
    console.info(`[dubbing-workflow] job=${input.dbJobId} failedPhaseDurationMs=${Date.now() - phaseStartedAt} totalDurationMs=${Date.now() - workflowStartedAt}`);
    const jobError = errorText(error);
    await updateHistory(input, { ...(savedDubbedBlobUrl ? { dubbed_blob_url: savedDubbedBlobUrl } : {}), status: 'failed', error_message: jobError });
    await sendJobEmail(input, 'failed', jobError);
    return { jobError };
  }
}

export async function retryQualityReview(input: JobInput & { dubbedBlobUrl: string }) {
  'use workflow';
  const reviewRunId = crypto.randomUUID();
  await updateHistory(input, { status: 'running', workflow_stage: 'gemini_voice_review', voice_review_completed: false, transcript_review_completed: false, error_message: null });
  try {
    await sendJobEmail(input, 'started', 'QA is being rerun using the saved Sarvam dub and Saaras transcripts. The video will not be dubbed or transcribed again.');
    const result = await runQa(input, input.dubbedBlobUrl, null, reviewRunId);
    if ('jobError' in result && typeof result.jobError === 'string') {
      await updateHistory(input, { dubbed_blob_url: input.dubbedBlobUrl, status: 'failed', error_message: result.jobError });
      await sendJobEmail(input, 'failed', result.jobError);
      return result;
    }
    await updateHistory(input, { dubbed_blob_url: input.dubbedBlobUrl, report_blob_url: result.reportBlobUrl, status: 'completed', workflow_stage: 'completed', voice_review_completed: result.voiceReviewComplete, transcript_review_completed: result.transcriptReviewComplete, issue_count: result.issueCount, error_message: result.reviewComplete ? null : `QA review incomplete: ${result.reviewWarning}` });
    await sendJobEmail(input, 'completed', result.reviewComplete ? 'The QA report for your saved Sarvam dub is ready in Satvic Studio.' : `The audio review finished, but the transcript cross-check or coverage is incomplete: ${result.reviewWarning}`);
    return result;
  } catch (error) {
    const jobError = errorText(error);
    await updateHistory(input, { dubbed_blob_url: input.dubbedBlobUrl, status: 'failed', error_message: jobError });
    await sendJobEmail(input, 'failed', jobError);
    return { jobError, dubbedBlobUrl: input.dubbedBlobUrl };
  }
}
