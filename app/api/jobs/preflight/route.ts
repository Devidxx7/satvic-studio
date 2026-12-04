import { createHash } from 'node:crypto';
import { DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { createClient } from '../../../../lib/supabase/server';
import { createAdminClient } from '../../../../lib/supabase/admin';
import { isChannelId, type ChannelId } from '../../../../features/products/registry';
import { channelIdFromUrl } from '../../../../lib/products/channel-scope';
import { getB2Client, getB2Config } from '../../../../lib/b2/client';
import { channelB2Prefix } from '../../../../lib/b2/job-paths';

export const runtime = 'nodejs';
export const maxDuration = 60;

const DEFAULT_LIMIT = 10 * 1024 * 1024 * 1024;
const RESERVE = 50 * 1024 * 1024;
const CACHE_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
const PROJECT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
type B2Item = { key: string; size: number; lastModified: Date };

async function inspectStorage(userId: string, channelId: ChannelId) {
  const admin = createAdminClient();
  const { data: jobs, error } = await admin.from('qa_jobs').select('original_b2_key,dubbed_b2_key,report_b2_key,updated_at').eq('user_id', userId).eq('channel_id', channelId).in('status', ['queued', 'running']);
  if (error) throw new Error(`Could not verify active jobs before cleanup: ${error.message}`);
  const activeKeys = new Set<string>();
  const activeCachePrefixes: string[] = [];
  for (const job of jobs || []) {
    if (new Date(job.updated_at).getTime() < Date.now() - 24 * 60 * 60 * 1000) continue;
    if (job.original_b2_key) activeKeys.add(job.original_b2_key);
    if (job.dubbed_b2_key) activeKeys.add(job.dubbed_b2_key);
    if (job.report_b2_key) activeKeys.add(job.report_b2_key);
    if (job.original_b2_key) {
      const fingerprint = createHash('sha256').update(job.original_b2_key).digest('hex');
      activeCachePrefixes.push(`${channelB2Prefix(userId, channelId)}cache/${fingerprint}/`);
    }
  }
  const config = getB2Config();
  const client = getB2Client();
  const objects: B2Item[] = [];
  let continuationToken: string | undefined;
  let listPages = 0;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: config.bucket, Prefix: channelB2Prefix(userId, channelId), ContinuationToken: continuationToken }));
    listPages += 1;
    objects.push(...(page.Contents || []).flatMap(object => object.Key && object.LastModified
      ? [{ key: object.Key, size: object.Size || 0, lastModified: object.LastModified }]
      : []));
    if (page.IsTruncated && !page.NextContinuationToken) throw new Error('Backblaze returned another page without a continuation token.');
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);
  return { objects, activeKeys, activeCachePrefixes, listPages, config, client };
}

async function checkGemini() {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw new Error('GEMINI_API_KEY is missing. Add it before starting a job.');
  const models = [...new Set([
    process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash',
    process.env.GEMINI_FALLBACK_MODEL?.trim() || 'gemini-3.5-flash-lite',
  ])];
  const timeoutMs = 15_000;
  let lastUnavailable = '';
  for (let modelIndex = 0; modelIndex < models.length; modelIndex++) {
    const model = models[modelIndex];
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, signal: controller.signal,
          body: JSON.stringify({ contents: [{ parts: [{ text: 'Reply READY only.' }] }], generationConfig: { maxOutputTokens: 8 } }),
        });
        if (response.ok) return modelIndex === 0 ? model : `${model} (fallback; ${models[0]} was unavailable)`;
        const payload = await response.json().catch(() => ({}));
        const providerMessage = payload?.error?.message || `HTTP ${response.status}`;
        if ((response.status === 503 || response.status === 429) && attempt === 0) {
          lastUnavailable = `${model}: ${providerMessage}`;
          await new Promise(resolve => setTimeout(resolve, 2_000));
          continue;
        }
        if (response.status === 503 || response.status === 429) {
          lastUnavailable = `${model}: ${providerMessage}`;
          break;
        }
        throw new Error(`Gemini readiness check failed for ${model} (HTTP ${response.status}): ${providerMessage}`);
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          lastUnavailable = `${model}: readiness request timed out after ${timeoutMs / 1000} seconds`;
          break;
        }
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  throw new Error(`Gemini could not take the readiness request on the primary or fallback model (${lastUnavailable}). No video was uploaded and Sarvam dubbing was not started. Wait and retry, or choose a different audio-capable fallback model.`);
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in before checking a job.' }, { status: 401 });
    try { getB2Config(); getB2Client(); } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : 'Configure Backblaze B2 before starting a job.' }, { status: 503 });
    }
    const body = await request.json();
    const channelId = isChannelId(body.channelId) ? body.channelId : null;
    if (!channelId || channelIdFromUrl(new URL(request.url)) !== channelId) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    const mode = body.mode === 'existing' ? 'existing' : 'sarvam';
    const action = body.action === 'prepare' ? 'prepare' : 'inspect';
    const originalBytes = Number(body.originalBytes);
    const dubbedBytes = Number(body.dubbedBytes || 0);
    const targetCount = body.targetCount == null ? 1 : Number(body.targetCount);
    const durationSeconds = Number(body.durationSeconds || 0);
    if (!Number.isSafeInteger(originalBytes) || originalBytes <= 0 || (mode === 'existing' && (!Number.isSafeInteger(dubbedBytes) || dubbedBytes <= 0))
      || (mode === 'sarvam' && (!Number.isSafeInteger(targetCount) || targetCount < 1 || targetCount > 12))) {
      return Response.json({ error: 'Select valid source and dub files first.' }, { status: 400 });
    }
    if (originalBytes > 450 * 1024 * 1024 || dubbedBytes > 450 * 1024 * 1024) return Response.json({ error: 'Each upload must be 450 MB or smaller for the current B2 multipart upload configuration.' }, { status: 413 });
    const estimatedGeminiBytesPerSecond = mode === 'sarvam' ? 20_000 : 16_000;
    if (Number.isFinite(durationSeconds) && durationSeconds > 0 && durationSeconds * estimatedGeminiBytesPerSecond > 18 * 1024 * 1024) {
      return Response.json({ error: 'This clip is likely too long for the current Gemini audio-review request limit. Split it into shorter clips (about 18–20 minutes or less) before starting, so Sarvam credits are not spent on a dub the QA stage cannot review.' }, { status: 413 });
    }
    if (!process.env.SARVAM_API_KEY?.trim()) return Response.json({ error: 'SARVAM_API_KEY is missing.' }, { status: 503 });
    if (mode === 'sarvam' && !process.env.DEEPGRAM_API_KEY?.trim()) return Response.json({ error: 'DEEPGRAM_API_KEY is missing. Add your Deepgram API key before uploading the source for speaker detection.' }, { status: 503 });
    if (mode === 'sarvam' && (!process.env.WORKFLOW_INTERNAL_TOKEN || !(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY))) {
      return Response.json({ error: 'Background job setup is incomplete. Check WORKFLOW_INTERNAL_TOKEN and SUPABASE_SECRET_KEY.' }, { status: 503 });
    }
    const geminiModel = action === 'inspect' ? await checkGemini() : (process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash');
    const requiredBytes = (mode === 'sarvam' ? originalBytes * (targetCount + 1) : originalBytes + dubbedBytes) + RESERVE;
    const configuredLimit = Number(process.env.B2_STORAGE_LIMIT_BYTES);
    const limitBytes = Number.isFinite(configuredLimit) && configuredLimit > 0 ? configuredLimit : DEFAULT_LIMIT;
    const { objects, activeKeys, activeCachePrefixes, listPages, config, client } = await inspectStorage(user.id, channelId);
    const totalBytes = objects.reduce((sum, object) => sum + object.size, 0);
    const freeBytes = Math.max(0, limitBytes - totalBytes);
    const isCleanupCandidate = (object: B2Item) => {
      const age = Date.now() - object.lastModified.getTime();
      const expired = object.key.includes('/cache/') ? age >= CACHE_RETENTION_MS : object.key.includes('/jobs/') && age >= PROJECT_RETENTION_MS;
      return expired && !activeKeys.has(object.key)
        && !(object.key.includes('/cache/') && activeCachePrefixes.some(prefix => object.key.startsWith(prefix)));
    };
    const reclaimable = objects.filter(isCleanupCandidate).reduce((sum, object) => sum + object.size, 0);
    let cleanup: B2Item[] = [];
    let cleanedBytes = 0;
    if (freeBytes < requiredBytes && action === 'prepare') {
      const eligible = objects
        .filter(isCleanupCandidate)
        .sort((a, b) => a.lastModified.getTime() - b.lastModified.getTime());
      let projected = freeBytes;
      for (const object of eligible) {
        cleanup.push(object);
        projected += object.size;
        if (projected >= requiredBytes) break;
      }
      if (cleanup.length) {
        for (let index = 0; index < cleanup.length; index += 1000) {
          const result = await client.send(new DeleteObjectsCommand({
            Bucket: config.bucket,
            Delete: { Objects: cleanup.slice(index, index + 1000).map(object => ({ Key: object.key })), Quiet: true },
          }));
          if (result.Errors?.length) throw new Error(`Backblaze did not delete ${result.Errors.length} expired file(s).`);
        }
        cleanedBytes = cleanup.reduce((sum, object) => sum + object.size, 0);
      }
    }
    console.info(JSON.stringify({
      event: 'b2_preflight',
      action,
      listPages,
      scannedObjects: objects.length,
      deleteCalls: Math.ceil(cleanup.length / 1000),
    }));
    const remainingBytes = Math.max(0, freeBytes + cleanedBytes);
    if (remainingBytes < requiredBytes && (action === 'prepare' || freeBytes + reclaimable < requiredBytes)) {
      return Response.json({
        ok: false,
        error: `Not enough estimated Backblaze B2 storage. Need about ${formatBytes(requiredBytes)} including a safety reserve, but only ${formatBytes(remainingBytes)} is available after retention-eligible cleanup.`,
        storage: { usedBytes: Math.max(0, totalBytes - cleanedBytes), limitBytes, availableBytes: remainingBytes, requiredBytes, cleanedBytes },
        geminiModel,
      }, { status: 507, headers: { 'cache-control': 'no-store' } });
    }
    return Response.json({
      ok: true, action, mode, geminiModel, cleanupNeeded: action === 'inspect' && freeBytes < requiredBytes,
      storage: { usedBytes: Math.max(0, totalBytes - cleanedBytes), limitBytes, availableBytes: remainingBytes, requiredBytes, cleanedBytes },
      reclaimableBytes: action === 'inspect' ? reclaimable : undefined,
      cleanup: cleanedBytes ? `Deleted ${cleanup.length} expired cache/media file(s) from this channel (${formatBytes(cleanedBytes)}). Files within their 3-day cache or 7-day project retention window, active jobs, and other channels' files were kept.` : null,
      limitations: 'Storage usage is estimated from the current channel prefix in Backblaze B2 and compared with B2_STORAGE_LIMIT_BYTES (10 GiB by default). Preflight cleanup only removes expired cache (3 days) and project data (7 days). Gemini readiness confirms only that the model responds now; it does not reserve quota or guarantee QA accuracy. Speaker counting uses Deepgram only. Saaras source transcripts and extracted source audio are cached for 3 days; each generated target dub and report is kept in B2 for 7 days. Gemini compares transcript narratives and reviews both audio tracks. FFmpeg scans the dubbed video locally for long freezes and black screens. Sarvam wallet credits must be checked in Sarvam Billing.',
    }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Preflight check failed.';
    console.error(`[api/jobs/preflight] ${message}`);
    return Response.json({ error: message }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
}

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
