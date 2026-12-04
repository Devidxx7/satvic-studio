import { GetObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { Readable } from 'node:stream';
import { sleep } from 'workflow';
import { createAdminClient } from '../lib/supabase/admin';
import { sendGmailJobEmail } from '../lib/email/gmail';
import { appUrl } from '../lib/app-url';
import { getB2Client, getB2Config } from '../lib/b2/client';
import { channelB2JobPrefix } from '../lib/b2/job-paths';
import type { ChannelId } from '../features/products/registry';

type JobInput = {
  channelId: ChannelId;
  folderId?: string | null;
  originalB2Key: string;
  originalName: string;
  sourceLanguage: string;
  targetLanguage: string;
  projectName: string;
  dbJobId: string;
  userId: string;
  notificationEmail: string;
};
type GeneratedJobInput = Omit<JobInput, 'targetLanguage' | 'dbJobId'> & {
  targetLanguages: string[];
  jobs: { targetLanguage: string; projectName: string; dbJobId: string }[];
  numSpeakers: number;
};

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

async function updateAllHistory(input: GeneratedJobInput, values: Record<string, unknown>) {
  'use step';
  try {
    const admin = createAdminClient();
    const { error } = await admin.from('qa_jobs')
      .update({ ...values, updated_at: new Date().toISOString() })
      .in('id', input.jobs.map(job => job.dbJobId))
      .eq('user_id', input.userId)
      .eq('channel_id', input.channelId);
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
  'Auto-detect': 'auto', Bodo: 'brx-IN', Dogri: 'doi-IN', Kashmiri: 'ks-IN', Konkani: 'kok-IN',
  Maithili: 'mai-IN', Manipuri: 'mni-IN', Nepali: 'ne-IN', Sanskrit: 'sa-IN', Santali: 'sat-IN',
  Sindhi: 'sd-IN', Urdu: 'ur-IN', Arabic: 'ar-SA', 'Chinese (Mandarin)': 'zh-CN', Dutch: 'nl-NL',
  French: 'fr-FR', German: 'de-DE', Indonesian: 'id-ID', Italian: 'it-IT', Japanese: 'ja-JP',
  Korean: 'ko-KR', Polish: 'pl-PL', Portuguese: 'pt-BR', Russian: 'ru-RU', Spanish: 'es-ES',
  Turkish: 'tr-TR', Vietnamese: 'vi-VN',
};

async function startSarvam(input: GeneratedJobInput) {
  'use step';
  const key = process.env.SARVAM_API_KEY?.trim();
  if (!key) throw new Error('SARVAM_API_KEY is not configured in Vercel.');
  const config = getB2Config();
  const source = await getB2Client().send(new GetObjectCommand({ Bucket: config.bucket, Key: input.originalB2Key }));
  if (!source.Body || !source.ContentLength) throw new Error('The uploaded source video could not be found or is empty in Backblaze B2.');
  console.info(JSON.stringify({ event: 'qa_media_fetch', stage: 'sarvam_source', sourceBytes: source.ContentLength }));
  const sourceLanguageCode = lang[input.sourceLanguage];
  if (!sourceLanguageCode) throw new Error(`Sarvam does not have a source-language code configured for ${input.sourceLanguage}.`);
  const targetLanguageCodes = input.targetLanguages.map(language => {
    const code = lang[language];
    if (!code) throw new Error(`Sarvam does not have a target-language code configured for ${language}.`);
    return code;
  });
  const createdResponse = await fetch(`${SARVAM}/jobs`, {
    method: 'POST', headers: { 'api-subscription-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ src_lang: sourceLanguageCode, target_langs: targetLanguageCodes, export_options: ['video', 'audio', 'srt'], voice_cloning: true, num_speakers: input.numSpeakers, register: 'modern-colloquial', job_name: input.projectName.slice(0, 120) || input.originalName, editor_flow: false }),
  });
  const created = await createdResponse.json().catch(() => ({}));
  if (!createdResponse.ok) throw new Error(`Sarvam could not create the dubbing job (${createdResponse.status}): ${created.message || created.detail || 'Unknown error'}`);
  const jobId = created.data?.job_id;
  const uploadUrl = created.data?.upload_url;
  if (!jobId || !uploadUrl) throw new Error('Sarvam did not return a dubbing job and upload URL.');
  // Sarvam's signed storage URL rejects chunked transfer uploads with HTTP 501.
  // Buffering sets Content-Length, which the signed upload endpoint accepts.
  const originalBytes = Uint8Array.from(await source.Body.transformToByteArray());
  const upload = await fetch(uploadUrl, { method: 'PUT', body: originalBytes, headers: { 'content-type': source.ContentType || 'application/octet-stream', 'x-ms-blob-type': 'BlockBlob' }, signal: AbortSignal.timeout(240_000) });
  if (!upload.ok) {
    const detail = (await upload.text().catch(() => '')).trim().slice(0, 700);
    throw new Error(`Uploading the original to Sarvam failed (${upload.status})${detail ? `: ${detail}` : `: ${upload.statusText || 'no provider detail'}`}.`);
  }
  const started = await fetch(`${SARVAM}/jobs/${encodeURIComponent(jobId)}/start`, { method: 'POST', headers: { 'api-subscription-key': key } });
  const startedBody = await started.json().catch(() => ({}));
  if (!started.ok) throw new Error(`Sarvam could not start dubbing (${started.status}): ${startedBody.message || startedBody.detail || 'Unknown error'}`);
  return { jobId };
}

function exportMatchesLanguage(exportItem: Json, targetLanguage: string): boolean {
  const code = lang[targetLanguage];
  if (!code) return false;
  const values = [
    exportItem.target_lang, exportItem.target_language, exportItem.target_language_code,
    exportItem.language, exportItem.language_code, exportItem.lang_code, exportItem.locale,
  ].filter((value): value is string => typeof value === 'string').map(value => value.trim().toLowerCase().replace(/_/g, '-'));
  return values.some(value => value === targetLanguage.toLowerCase() || value === code.toLowerCase());
}

async function checkSarvam(jobId: string, targetLanguages: string[]) {
  'use step';
  const key = process.env.SARVAM_API_KEY?.trim();
  if (!key) throw new Error('SARVAM_API_KEY is not configured in Vercel.');
  const headers = { 'api-subscription-key': key };
  const response = await fetch(`${SARVAM}/jobs/${encodeURIComponent(jobId)}/live-status`, { headers, cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Sarvam status returned ${response.status}: ${body.message || body.detail || 'Unknown error'}`);
  const live = body.data || {};
  if (live.status === 'failed') throw new Error(live.error_message || 'Sarvam dubbing failed.');
  if (!['completed', 'partial_failure'].includes(live.status)) return { ready: false, results: [], progress: Number(live.progress) || 0, step: live.current_step_label || 'Sarvam is creating the dub' };
  const exportResponse = await fetch(`${SARVAM}/jobs/${encodeURIComponent(jobId)}/export-status?limit=100`, { headers, cache: 'no-store' });
  const exportBody = await exportResponse.json().catch(() => ({}));
  if (!exportResponse.ok) throw new Error(`Sarvam export status returned ${exportResponse.status}.`);
  const exports = (exportBody.data?.exports || []).filter((item: Json) => ['video', 'audio', 'srt'].includes(item.export_type));
  const getExport = (targetLanguage: string, exportType: string) => {
    const matches = exports.filter((item: Json) => item.export_type === exportType && exportMatchesLanguage(item, targetLanguage));
    const completed = matches.find((item: Json) => item.status === 'completed' && !item.is_stale && typeof item.download_url === 'string');
    const failed = matches.find((item: Json) => item.status === 'failed' && !item.is_stale);
    return { completed, failed, settled: Boolean(completed || failed) };
  };
  const results = targetLanguages.map(targetLanguage => {
    const video = getExport(targetLanguage, 'video');
    const audio = getExport(targetLanguage, 'audio');
    const subtitles = getExport(targetLanguage, 'srt');
    return {
      targetLanguage,
      downloadUrl: video.completed?.download_url as string | undefined,
      audioDownloadUrl: audio.completed?.download_url as string | undefined,
      subtitleDownloadUrl: subtitles.completed?.download_url as string | undefined,
      error: video.failed?.error_message || undefined,
      audioError: audio.failed?.error_message || undefined,
      subtitleError: subtitles.failed?.error_message || undefined,
      exportsSettled: video.settled && audio.settled && subtitles.settled,
    };
  });
  if (targetLanguages.length > 1 && exports.length && exports.every((item: Json) => ![item.target_lang, item.target_language, item.target_language_code, item.language, item.language_code, item.lang_code, item.locale].some(value => typeof value === 'string'))) {
    throw new Error('Sarvam returned multiple exports without target-language identifiers. The exports cannot be safely matched to their QA projects.');
  }
  const ready = results.every(result => result.exportsSettled);
  return ready
    ? { ready: true, results, progress: 100, step: 'Sarvam exports are ready; starting transcript and audio QA' }
    : { ready: false, results, progress: 90, step: 'Sarvam is rendering the video, voice audio, and subtitle exports' };
}

async function saveDub(downloadUrl: string, userId: string, channelId: ChannelId, jobId: string, targetLanguage: string) {
  'use step';
  const response = await fetch(downloadUrl, { cache: 'no-store', signal: AbortSignal.timeout(240_000) });
  if (!response.ok || !response.body) throw new Error(`Downloading the Sarvam dub failed (${response.status}).`);
  const config = getB2Config();
  const key = `${channelB2JobPrefix(userId, channelId, jobId)}dubs/${targetLanguage.toLowerCase().replace(/[^\w-]+/g, '-')}.mp4`;
  const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>);
  await new Upload({
    client: getB2Client(),
    params: { Bucket: config.bucket, Key: key, Body: body, ContentType: 'video/mp4', Metadata: { 'satvic-asset': 'dub' } },
    partSize: 8 * 1024 * 1024,
    queueSize: 2,
    leavePartsOnError: false,
  }).done();
  return key;
}

async function saveSarvamAsset(downloadUrl: string, userId: string, channelId: ChannelId, jobId: string, targetLanguage: string, asset: 'audio' | 'srt') {
  'use step';
  const response = await fetch(downloadUrl, { cache: 'no-store', signal: AbortSignal.timeout(240_000) });
  if (!response.ok || !response.body) throw new Error(`Downloading the Sarvam ${asset} export failed (${response.status}).`);
  const config = getB2Config();
  const languageKey = targetLanguage.toLowerCase().replace(/[^\w-]+/g, '-');
  const key = `${channelB2JobPrefix(userId, channelId, jobId)}dubs/${languageKey}/${asset === 'audio' ? 'voice.wav' : 'captions.srt'}`;
  const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>);
  await new Upload({
    client: getB2Client(),
    params: {
      Bucket: config.bucket,
      Key: key,
      Body: body,
      ContentType: asset === 'audio' ? 'audio/wav' : 'application/x-subrip',
      Metadata: { 'satvic-asset': asset === 'audio' ? 'dub-audio' : 'dub-subtitles' },
    },
    partSize: 8 * 1024 * 1024,
    queueSize: 2,
    leavePartsOnError: false,
  }).done();
  return key;
}

async function runQaAttempt(input: JobInput, dubbedB2Key: string, reviewRunId?: string) {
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
      body: JSON.stringify({ originalB2Key: input.originalB2Key, dubbedB2Key, generatedBySarvam: true, reviewOnly: Boolean(reviewRunId), reviewRunId, originalName: input.originalName, projectName: input.projectName, sourceLanguage: input.sourceLanguage, targetLanguage: input.targetLanguage, channelId: input.channelId, historyJobId: input.dbJobId, userId: input.userId, notificationEmail: input.notificationEmail }),
      signal: AbortSignal.timeout(285_000),
    });
  } catch (error) {
    const detail = errorText(error);
    const timedOut = /timeout|timed out|abort/i.test(detail);
    return { jobError: timedOut
      ? 'QA did not finish within Vercel’s request window. Your saved dub is safe. Retry resumes saved Gemini QA checkpoints; it will not create another dub.'
      : `Could not reach the QA API at ${appUrl}/api/analyze: ${detail}`, dubbedB2Key };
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
        return { jobError: message, dubbedB2Key };
      }
      return { jobError: `QA did not finish within Vercel’s request window. Your saved dub is safe. The workflow will resume from the last saved QA checkpoint; it will not create another dub.`, dubbedB2Key };
    }
    return { jobError: `QA failed (HTTP ${response.status}): ${message}`, dubbedB2Key };
  }
  if (!body) {
    return { jobError: `QA returned HTTP ${response.status}, but the response was not JSON (${response.headers.get('content-type') || 'unknown content type'}): ${text.trim().slice(0, 1200) || 'empty response'}`, dubbedB2Key };
  }
  const reportB2Key = response.headers.get('x-satvic-report-b2-key');
  if (!reportB2Key) {
    return { jobError: 'The QA API did not return a valid saved Backblaze B2 report key.', dubbedB2Key };
  }
  const reviewComplete = body.reviewComplete === true;
  const reviewWarning = reviewComplete ? null : body.transcriptCrossCheckError || (Array.isArray(body.reviewCoverageWarnings) ? body.reviewCoverageWarnings.join(' ') : '') || 'The transcript cross-check or timing coverage did not complete.';
  return { reportB2Key, dubbedB2Key, issueCount: Array.isArray(body.findings) ? body.findings.length : 0, reviewComplete, voiceReviewComplete: body.audioReviewCompleted === true, transcriptReviewComplete: body.transcriptCrossCheckAvailable === true, reviewWarning };
}

async function runQa(input: JobInput, dubbedB2Key: string, reviewRunId?: string) {
  // Timed-out QA resumes saved checkpoints; explicit reruns reuse stored transcripts without new Saaras jobs.
  const maxResumeAttempts = 40;
  for (let attempt = 1; attempt <= maxResumeAttempts; attempt += 1) {
    const result = await runQaAttempt(input, dubbedB2Key, reviewRunId);
    if (!('jobError' in result) || typeof result.jobError !== 'string') return result;
    const canResumeSarvam = /Sarvam transcription job .+ is still processing/i.test(result.jobError);
    const canResumeCheckpoint = /QA did not finish within Vercel|QA reached Vercel|QA checkpoint retry:/i.test(result.jobError);
    if ((!canResumeSarvam && !canResumeCheckpoint) || attempt === maxResumeAttempts) return result;
    console.info(`[dubbing-workflow] job=${input.dbJobId} resuming saved QA checkpoint check=${attempt + 1}/${maxResumeAttempts}`);
    await sleep(canResumeSarvam ? '10s' : '20s');
  }
  return { jobError: reviewRunId
    ? 'QA could not finish after repeated checks. The saved dub and Saaras transcripts are safe; retry QA to resume review checkpoints without transcribing again.'
    : 'QA could not finish after repeated checks. The saved Sarvam dub is safe; retry QA to resume saved Saaras transcription and Gemini review checkpoints.', dubbedB2Key };
}

export async function generateAndReview(input: GeneratedJobInput) {
  'use workflow';
  const workflowStartedAt = Date.now();
  let phaseStartedAt = workflowStartedAt;
  const emailInput: JobInput = { ...input, targetLanguage: input.targetLanguages.join(', '), dbJobId: input.jobs[0].dbJobId };
  const targetInput = (job: GeneratedJobInput['jobs'][number]): JobInput => ({ ...input, ...job });
  const logPhase = (phase: string, metrics: Record<string, number> = {}) => {
    console.info(JSON.stringify({
      event: 'dubbing_workflow_phase',
      jobId: emailInput.dbJobId,
      phase,
      durationMs: Date.now() - phaseStartedAt,
      ...metrics,
    }));
    phaseStartedAt = Date.now();
  };
  await updateAllHistory(input, { status: 'running', workflow_stage: 'uploaded' });
  try {
    const hostedOnVercel = Boolean(process.env.VERCEL);
    await sendJobEmail(emailInput, 'started', hostedOnVercel
      ? `Your source video has been accepted for ${input.targetLanguages.join(', ')}. The background workflow has started on Vercel; you can close your browser or turn off your computer. We will email you again when it completes or fails.`
      : 'Your video has been accepted and the background workflow has started locally. Keep this computer and the local development server running until the job finishes.');
    phaseStartedAt = Date.now();
    await updateAllHistory(input, { workflow_stage: 'sending_to_sarvam' });
    const { jobId } = await startSarvam(input);
    await updateAllHistory(input, { workflow_stage: 'dubbing', sarvam_job_id: jobId });
    logPhase('sarvam-upload-and-start');
    const deadline = Date.now() + 12 * 60 * 60 * 1000;
    let pollCount = 0;
    let current = { ready: false, progress: 0, step: 'Sarvam is creating the dub exports', results: [] as Awaited<ReturnType<typeof checkSarvam>>['results'] } as Awaited<ReturnType<typeof checkSarvam>>;
    while (Date.now() < deadline) {
      await sleep(pollCount < 6 ? '5s' : '30s');
      current = await checkSarvam(jobId, input.targetLanguages);
      pollCount += 1;
      if (current.ready) break;
    }
    if (!current.ready) throw new Error('Sarvam has not finished all requested language exports within 12 hours.');
    logPhase('sarvam-dub-and-export', { statusChecks: pollCount });
    const targetResults: { targetLanguage: string; status: 'completed' | 'failed'; error?: string }[] = [];
    for (const job of input.jobs) {
      const currentJob = targetInput(job);
      const targetResult = (current.results || []).find(result => result.targetLanguage === job.targetLanguage);
      if (!targetResult || targetResult.error || !targetResult.downloadUrl) {
        const jobError = targetResult?.error || `Sarvam did not return a video export for ${job.targetLanguage}.`;
        await updateHistory(currentJob, { status: 'failed', workflow_stage: 'dubbing', error_message: jobError });
        targetResults.push({ targetLanguage: job.targetLanguage, status: 'failed', error: jobError });
        continue;
      }
      let savedDubbedB2Key: string | null = null;
      try {
        savedDubbedB2Key = await saveDub(targetResult.downloadUrl, input.userId, input.channelId, job.dbJobId, job.targetLanguage);
        const exportAssets: Record<string, unknown> = {
          dubbed_b2_key: savedDubbedB2Key,
          dubbed_audio_error: targetResult.audioError || null,
          subtitle_error: targetResult.subtitleError || null,
          status: 'running',
          workflow_stage: 'dubbing_complete',
          error_message: null,
        };
        if (targetResult.audioDownloadUrl) {
          try {
            exportAssets.dubbed_audio_b2_key = await saveSarvamAsset(targetResult.audioDownloadUrl, input.userId, input.channelId, job.dbJobId, job.targetLanguage, 'audio');
          } catch (error) {
            exportAssets.dubbed_audio_error = errorText(error);
          }
        }
        if (targetResult.subtitleDownloadUrl) {
          try {
            exportAssets.subtitle_b2_key = await saveSarvamAsset(targetResult.subtitleDownloadUrl, input.userId, input.channelId, job.dbJobId, job.targetLanguage, 'srt');
          } catch (error) {
            exportAssets.subtitle_error = errorText(error);
          }
        }
        await updateHistory(currentJob, exportAssets);
        logPhase(`store-dub-video-${job.targetLanguage}`);
        const result = await runQa(currentJob, savedDubbedB2Key);
        logPhase(`qa-and-report-storage-${job.targetLanguage}`);
        if ('jobError' in result && typeof result.jobError === 'string') {
          await updateHistory(currentJob, { dubbed_b2_key: result.dubbedB2Key || savedDubbedB2Key, status: 'failed', error_message: result.jobError });
          targetResults.push({ targetLanguage: job.targetLanguage, status: 'failed', error: result.jobError });
          continue;
        }
        await updateHistory(currentJob, { dubbed_b2_key: result.dubbedB2Key, report_b2_key: result.reportB2Key, status: 'completed', workflow_stage: 'completed', voice_review_completed: result.voiceReviewComplete, transcript_review_completed: result.transcriptReviewComplete, issue_count: result.issueCount, error_message: result.reviewComplete ? null : `QA review incomplete: ${result.reviewWarning}` });
        targetResults.push({ targetLanguage: job.targetLanguage, status: 'completed' });
      } catch (error) {
        const jobError = errorText(error);
        await updateHistory(currentJob, { ...(savedDubbedB2Key ? { dubbed_b2_key: savedDubbedB2Key } : {}), status: 'failed', error_message: jobError });
        targetResults.push({ targetLanguage: job.targetLanguage, status: 'failed', error: jobError });
      }
    }
    const failedTargets = targetResults.filter(result => result.status === 'failed');
    const completedTargets = targetResults.filter(result => result.status === 'completed');
    const summary = completedTargets.length
      ? `Sarvam completed ${completedTargets.length} of ${targetResults.length} requested dubs. Their reports are in Satvic Studio.${failedTargets.length ? ` Failed targets: ${failedTargets.map(result => `${result.targetLanguage} (${result.error})`).join('; ')}` : ''}`
      : `No requested dub completed. ${failedTargets.map(result => `${result.targetLanguage}: ${result.error}`).join('; ')}`;
    await sendJobEmail(emailInput, completedTargets.length ? 'completed' : 'failed', summary);
    console.info(`[dubbing-workflow] job=${emailInput.dbJobId} totalDurationMs=${Date.now() - workflowStartedAt}`);
    return { targetResults };
  } catch (error) {
    console.info(`[dubbing-workflow] job=${emailInput.dbJobId} failedPhaseDurationMs=${Date.now() - phaseStartedAt} totalDurationMs=${Date.now() - workflowStartedAt}`);
    const jobError = errorText(error);
    await updateAllHistory(input, { status: 'failed', error_message: jobError });
    await sendJobEmail(emailInput, 'failed', jobError);
    return { jobError };
  }
}

export async function retryQualityReview(input: JobInput & { dubbedB2Key: string }) {
  'use workflow';
  const reviewRunId = crypto.randomUUID();
  await updateHistory(input, { status: 'running', workflow_stage: 'gemini_voice_review', voice_review_completed: false, transcript_review_completed: false, error_message: null });
  try {
    await sendJobEmail(input, 'started', 'QA is being rerun using the saved Sarvam dub and transcripts. The video will not be dubbed or transcribed again.');
    const result = await runQa(input, input.dubbedB2Key, reviewRunId);
    if ('jobError' in result && typeof result.jobError === 'string') {
      await updateHistory(input, { dubbed_b2_key: input.dubbedB2Key, status: 'failed', error_message: result.jobError });
      await sendJobEmail(input, 'failed', result.jobError);
      return result;
    }
    await updateHistory(input, { dubbed_b2_key: input.dubbedB2Key, report_b2_key: result.reportB2Key, status: 'completed', workflow_stage: 'completed', voice_review_completed: result.voiceReviewComplete, transcript_review_completed: result.transcriptReviewComplete, issue_count: result.issueCount, error_message: result.reviewComplete ? null : `QA review incomplete: ${result.reviewWarning}` });
    await sendJobEmail(input, 'completed', result.reviewComplete ? 'The QA report for your saved Sarvam dub is ready in Satvic Studio.' : `The audio review finished, but the transcript cross-check or coverage is incomplete: ${result.reviewWarning}`);
    return result;
  } catch (error) {
    const jobError = errorText(error);
    await updateHistory(input, { dubbed_b2_key: input.dubbedB2Key, status: 'failed', error_message: jobError });
    await sendJobEmail(input, 'failed', jobError);
    return { jobError, dubbedB2Key: input.dubbedB2Key };
  }
}
