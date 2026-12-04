import { randomUUID } from 'node:crypto';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Upload } from '@aws-sdk/lib-storage';
import { Readable } from 'node:stream';
import { createAdminClient } from '../../../../lib/supabase/admin';
import { createClient } from '../../../../lib/supabase/server';
import { getB2Client, getB2Config } from '../../../../lib/b2/client';
import { channelB2JobPrefix } from '../../../../lib/b2/job-paths';
import { channelIdFromUrl } from '../../../../lib/products/channel-scope';
import { callYoutubeWorker } from '../../../../lib/youtube/worker';

export const runtime = 'nodejs';
export const maxDuration = 300;

const languageCodes: Record<string, string> = {
  English: 'en-IN', Hindi: 'hi-IN', Tamil: 'ta-IN', Telugu: 'te-IN', Gujarati: 'gu-IN',
  Kannada: 'kn-IN', Bengali: 'bn-IN', Marathi: 'mr-IN', Punjabi: 'pa-IN',
  Malayalam: 'ml-IN', Odia: 'or-IN', Assamese: 'as-IN',
};
const SARVAM = 'https://api.sarvam.ai/dubbing';

type ExportEntry = {
  export_type?: string;
  target_language?: string;
  target_lang?: string;
  language?: string;
  status?: string;
  is_stale?: boolean;
  download_url?: string;
  error_message?: string;
};

function isSameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function matchesLanguage(item: ExportEntry, languageCode: string) {
  return [item.target_language, item.target_lang, item.language]
    .some(value => typeof value === 'string' && value.trim().toLowerCase().replace(/_/g, '-') === languageCode.toLowerCase());
}

async function sarvamJson(path: string, init?: RequestInit) {
  const key = process.env.SARVAM_API_KEY?.trim();
  if (!key) throw new Error('SARVAM_API_KEY is not configured.');
  const response = await fetch(`${SARVAM}${path}`, {
    ...init,
    headers: { 'api-subscription-key': key, ...(init?.headers || {}) },
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : 'Unknown Sarvam error.';
    throw new Error(`Sarvam export request failed (${response.status}): ${detail}`);
  }
  return body;
}

async function ensureFreshExports(jobId: string, languages: string[]) {
  const status = await sarvamJson(`/jobs/${encodeURIComponent(jobId)}/export-status?limit=100`);
  const exports = Array.isArray(status.data?.exports) ? status.data.exports as ExportEntry[] : [];
  const refreshes: string[] = [];

  for (const language of languages) {
    const code = languageCodes[language];
    if (!code) throw new Error(`Sarvam does not have a YouTube language mapping for ${language}.`);
    for (const exportType of ['audio', 'srt']) {
      const current = exports.find(item => item.export_type === exportType && matchesLanguage(item, code));
      if (current?.status === 'completed' && current.is_stale === false && typeof current.download_url === 'string') continue;
      if (current && ['queued', 'in_progress', 'processing'].includes(String(current.status))) {
        refreshes.push(`${language} ${exportType}`);
        continue;
      }
      await sarvamJson(`/jobs/${encodeURIComponent(jobId)}/export`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target_language: code, export_type: exportType }),
      });
      refreshes.push(`${language} ${exportType}`);
    }
  }

  if (refreshes.length) return { pending: true as const, refreshes };
  return { pending: false as const, exports };
}

async function copyExportToB2(downloadUrl: string, key: string, contentType: string) {
  const response = await fetch(downloadUrl, { cache: 'no-store', signal: AbortSignal.timeout(240_000) });
  if (!response.ok || !response.body) throw new Error(`Downloading the latest Sarvam export failed (${response.status}).`);
  const config = getB2Config();
  const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>);
  await new Upload({
    client: getB2Client(),
    params: { Bucket: config.bucket, Key: key, Body: body, ContentType: contentType },
    partSize: 8 * 1024 * 1024,
    queueSize: 2,
    leavePartsOnError: false,
  }).done();
  return getSignedUrl(getB2Client(), new GetObjectCommand({ Bucket: config.bucket, Key: key }), { expiresIn: 3600 });
}

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) return Response.json({ error: 'Publish from Satvic Studio.' }, { status: 403 });
    const channelId = channelIdFromUrl(new URL(request.url));
    if (!channelId) return Response.json({ error: 'Choose a valid Satvic channel.' }, { status: 400 });
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in before publishing.' }, { status: 401 });
    const body = await request.json().catch(() => null) as {
      folderId?: unknown;
      videoMappings?: unknown;
    } | null;
    const folderId = typeof body?.folderId === 'string' ? body.folderId : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(folderId)) {
      return Response.json({ error: 'Choose a valid project folder.' }, { status: 400 });
    }
    if (!Array.isArray(body?.videoMappings)) return Response.json({ error: 'Choose a YouTube video for each source video.' }, { status: 400 });

    const admin = createAdminClient();
    const { data: folder, error: folderError } = await admin.from('qa_folders')
      .select('id,user_id,channel_id,name')
      .eq('id', folderId)
      .eq('channel_id', channelId)
      .maybeSingle();
    if (folderError) throw folderError;
    if (!folder || folder.user_id !== user.id) return Response.json({ error: 'Only the project folder owner can publish its videos.' }, { status: 403 });

    const { data: rows, error: jobsError } = await admin.from('qa_jobs')
      .select('id,user_id,channel_id,folder_id,run_id,sarvam_job_id,project_name,target_language,status,workflow_mode,user_reviewed,dubbed_b2_key,dubbed_audio_b2_key,subtitle_b2_key')
      .eq('folder_id', folderId)
      .eq('channel_id', channelId)
      .order('created_at', { ascending: true });
    if (jobsError) throw jobsError;
    if (!rows?.length) return Response.json({ error: 'This folder has no dub projects to publish.' }, { status: 409 });
    if (rows.some(row => row.user_id !== user.id)) {
      return Response.json({ error: 'This folder contains projects owned by another user. Publish from a folder containing only your own projects.' }, { status: 403 });
    }
    const notReady = rows.filter(row => row.status !== 'completed' || !row.user_reviewed);
    if (notReady.length) {
      return Response.json({
        error: `Every dub in this folder must be marked Ready before publishing. ${notReady.length} project${notReady.length === 1 ? ' is' : 's are'} not Ready.`,
        notReady: notReady.map(row => ({ projectName: row.project_name, targetLanguage: row.target_language, status: row.status, ready: Boolean(row.user_reviewed) })),
      }, { status: 409 });
    }
    if (rows.some(row => row.workflow_mode !== 'sarvam' || !row.sarvam_job_id || !row.dubbed_b2_key)) {
      return Response.json({ error: 'Every project must be a completed Sarvam dub with its source job and B2 video available.' }, { status: 409 });
    }

    const grouped = new Map<string, typeof rows>();
    for (const row of rows) grouped.set(row.sarvam_job_id!, [...(grouped.get(row.sarvam_job_id!) || []), row]);
    const mappings = body.videoMappings as Array<{ sarvamJobId?: unknown; videoId?: unknown }>;
    if (mappings.length !== grouped.size) return Response.json({ error: 'Select one existing YouTube video for every source video in this folder.' }, { status: 400 });
    const mappingByJobId = new Map<string, string>();
    for (const mapping of mappings) {
      if (typeof mapping.sarvamJobId !== 'string' || typeof mapping.videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(mapping.videoId) || mappingByJobId.has(mapping.sarvamJobId)) {
        return Response.json({ error: 'A source-to-YouTube video selection is invalid.' }, { status: 400 });
      }
      mappingByJobId.set(mapping.sarvamJobId, mapping.videoId);
    }
    if ([...mappingByJobId.values()].length !== new Set(mappingByJobId.values()).size) {
      return Response.json({ error: 'Each source video must map to a different YouTube video.' }, { status: 400 });
    }
    if ([...grouped.keys()].some(jobId => !mappingByJobId.has(jobId))) {
      return Response.json({ error: 'Select an existing YouTube video for every source video in this folder.' }, { status: 400 });
    }

    const channelResponse = await callYoutubeWorker('/channels');
    const connected = Array.isArray(channelResponse.channels) && channelResponse.channels.some((item: any) => item.channelId === channelId && item.connected === true);
    if (!connected) return Response.json({ error: 'Connect this YouTube channel in Video Manager before publishing.' }, { status: 409 });
    const videoResponse = await callYoutubeWorker(`/videos?channelId=${encodeURIComponent(channelId)}`);
    const availableVideos = Array.isArray(videoResponse.videos) ? videoResponse.videos as Array<{ videoId: string; title: string }> : [];
    if ([...mappingByJobId.values()].some(videoId => !availableVideos.some(video => video.videoId === videoId))) {
      return Response.json({ error: 'One or more selected videos are not available in the connected YouTube channel. Refresh the video list.' }, { status: 409 });
    }

    const tasks = [];
    for (const [sarvamJobId, languageRows] of grouped) {
      const languages = languageRows.map(row => row.target_language);
      const exportResult = await ensureFreshExports(sarvamJobId, languages);
      if (exportResult.pending) {
        return Response.json({
          status: 'preparing',
          error: 'Sarvam is creating fresh audio and subtitle exports for the latest edits. Satvic Studio will check again shortly.',
          refreshes: exportResult.refreshes,
        }, { status: 202, headers: { 'cache-control': 'no-store' } });
      }

      const tracks = [];
      for (const row of languageRows) {
        const code = languageCodes[row.target_language];
        const audio = exportResult.exports.find(item => item.export_type === 'audio' && matchesLanguage(item, code!) && item.status === 'completed' && item.is_stale === false && typeof item.download_url === 'string');
        const subtitle = exportResult.exports.find(item => item.export_type === 'srt' && matchesLanguage(item, code!) && item.status === 'completed' && item.is_stale === false && typeof item.download_url === 'string');
        if (!audio?.download_url || !subtitle?.download_url) {
          return Response.json({ error: `Sarvam does not have fresh audio and SRT exports for ${row.target_language}.` }, { status: 409 });
        }
        const languageKey = row.target_language.toLowerCase().replace(/[^\w-]+/g, '-');
        const jobPrefix = channelB2JobPrefix(user.id, channelId, row.id);
        const audioKey = `${jobPrefix}dubs/${languageKey}/voice.wav`;
        const subtitleKey = `${jobPrefix}dubs/${languageKey}/captions.srt`;
        const audioUrl = await copyExportToB2(audio.download_url, audioKey, 'audio/wav');
        const subtitleUrl = await copyExportToB2(subtitle.download_url, subtitleKey, 'application/x-subrip');
        const { error: saveError } = await admin.from('qa_jobs')
          .update({ dubbed_audio_b2_key: audioKey, subtitle_b2_key: subtitleKey, dubbed_audio_error: null, subtitle_error: null, updated_at: new Date().toISOString() })
          .eq('id', row.id)
          .eq('user_id', user.id)
          .eq('channel_id', channelId);
        if (saveError) throw saveError;
        tracks.push({ language: row.target_language, audioUrl, subtitleUrl });
      }
      const videoId = mappingByJobId.get(sarvamJobId)!;
      const selectedVideo = availableVideos.find(video => video.videoId === videoId)!;
      tasks.push({ videoId, videoTitle: selectedVideo.title, tracks });
    }

    const publishId = randomUUID();
    const { error: createRunError } = await admin.from('youtube_publish_runs').insert({
      id: publishId,
      user_id: user.id,
      channel_id: channelId,
      folder_id: folderId,
      status: 'queued',
      progress: 0,
      results: [],
    });
    if (createRunError) throw createRunError;
    try {
      const workerResult = await callYoutubeWorker('/publish', {
        method: 'POST',
        body: JSON.stringify({ jobId: publishId, channelId, tasks }),
      });
      const { error: updateError } = await admin.from('youtube_publish_runs')
        .update({ status: workerResult.status || 'queued', updated_at: new Date().toISOString() })
        .eq('id', publishId)
        .eq('user_id', user.id);
      if (updateError) throw updateError;
      return Response.json({ publishId, status: workerResult.status || 'queued' }, { status: 202, headers: { 'cache-control': 'no-store' } });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The YouTube worker could not start this publish.';
      await admin.from('youtube_publish_runs').update({ status: 'failed', error_message: message, updated_at: new Date().toISOString() }).eq('id', publishId);
      throw error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not publish to YouTube.';
    console.error(`[api/youtube/publish] ${message}`);
    return Response.json({ error: message }, { status: 502 });
  }
}
