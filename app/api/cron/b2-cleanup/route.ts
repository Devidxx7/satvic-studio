import { createHash } from 'node:crypto';
import { DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { del as deleteLegacyBlobs, list as listLegacyBlobs } from '@vercel/blob';
import { createAdminClient } from '../../../../lib/supabase/admin';
import { getB2Client, getB2Config } from '../../../../lib/b2/client';
import { channelB2Prefix } from '../../../../lib/b2/job-paths';

export const runtime = 'nodejs';
export const maxDuration = 300;

const CACHE_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
const PROJECT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const ACTIVE_JOB_GRACE_MS = 24 * 60 * 60 * 1000;
const DELETE_BATCH_SIZE = 1000;
const LEGACY_BLOB_PREFIXES = ['satvic-users/', 'satvic-jobs/'] as const;

function isAuthorized(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret && request.headers.get('authorization') === `Bearer ${secret}`);
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) return Response.json({ error: 'Unauthorized.' }, { status: 401 });

  try {
    const config = getB2Config();
    const client = getB2Client();
    const admin = createAdminClient();
    const { data: activeJobs, error: activeJobsError } = await admin
      .from('qa_jobs')
      .select('user_id,channel_id,original_b2_key,dubbed_b2_key,report_b2_key,dubbed_audio_b2_key,subtitle_b2_key,updated_at')
      .in('status', ['queued', 'running']);
    if (activeJobsError) throw new Error(`Could not check active QA jobs: ${activeJobsError.message}`);

    const activeKeys = new Set<string>();
    const activeCachePrefixes: string[] = [];
    for (const job of activeJobs || []) {
      if (new Date(job.updated_at).getTime() < Date.now() - ACTIVE_JOB_GRACE_MS) continue;
      for (const key of [job.original_b2_key, job.dubbed_b2_key, job.report_b2_key, job.dubbed_audio_b2_key, job.subtitle_b2_key]) {
        if (key) activeKeys.add(key);
      }
      if (job.original_b2_key) {
        const fingerprint = createHash('sha256').update(job.original_b2_key).digest('hex');
        activeCachePrefixes.push(`${channelB2Prefix(job.user_id, job.channel_id)}cache/${fingerprint}/`);
      }
    }

    const cutoffCache = Date.now() - CACHE_RETENTION_MS;
    const cutoffProject = Date.now() - PROJECT_RETENTION_MS;
    const expiredKeys: string[] = [];
    let continuationToken: string | undefined;
    let listPages = 0;
    let scannedObjects = 0;
    do {
      const page = await client.send(new ListObjectsV2Command({
        Bucket: config.bucket,
        Prefix: 'satvic-',
        ContinuationToken: continuationToken,
      }));
      listPages += 1;
      scannedObjects += page.Contents?.length || 0;
      for (const object of page.Contents || []) {
        if (!object.Key || !object.LastModified) continue;
        const isCache = object.Key.includes('/cache/');
        const isProjectFile = object.Key.includes('/jobs/') || object.Key.startsWith('satvic-archive/');
        const cutoff = isCache ? cutoffCache : isProjectFile ? cutoffProject : null;
        if (cutoff === null || object.LastModified.getTime() >= cutoff || activeKeys.has(object.Key)) continue;
        if (isCache && activeCachePrefixes.some(prefix => object.Key!.startsWith(prefix))) continue;
        expiredKeys.push(object.Key);
      }
      if (page.IsTruncated && !page.NextContinuationToken) throw new Error('Backblaze returned another page without a continuation token.');
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (continuationToken);

    for (let index = 0; index < expiredKeys.length; index += DELETE_BATCH_SIZE) {
      const result = await client.send(new DeleteObjectsCommand({
        Bucket: config.bucket,
        Delete: { Objects: expiredKeys.slice(index, index + DELETE_BATCH_SIZE).map(Key => ({ Key })), Quiet: true },
      }));
      if (result.Errors?.length) throw new Error(`Backblaze did not delete ${result.Errors.length} expired file(s).`);
    }

    let deletedLegacyBlobs = 0;
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const { data: legacyActiveJobs, error: legacyJobsError } = await admin
        .from('qa_jobs')
        .select('original_blob_url,dubbed_blob_url,report_blob_url,updated_at')
        .in('status', ['queued', 'running']);
      if (legacyJobsError) throw new Error(`Could not check legacy Blob jobs: ${legacyJobsError.message}`);
      const activeBlobUrls = new Set<string>();
      for (const job of legacyActiveJobs || []) {
        if (new Date(job.updated_at).getTime() < Date.now() - ACTIVE_JOB_GRACE_MS) continue;
        for (const url of [job.original_blob_url, job.dubbed_blob_url, job.report_blob_url]) {
          if (url) activeBlobUrls.add(url);
        }
      }
      const expiredBlobUrls: string[] = [];
      let blobCursor: string | undefined;
      do {
        const page = await listLegacyBlobs({ prefix: 'satvic-', limit: 1000, cursor: blobCursor });
        for (const blob of page.blobs) {
          if (!LEGACY_BLOB_PREFIXES.some(prefix => blob.pathname.startsWith(prefix))) continue;
          if (activeBlobUrls.has(blob.url) || Date.now() - blob.uploadedAt.getTime() < PROJECT_RETENTION_MS) continue;
          expiredBlobUrls.push(blob.url);
        }
        if (page.hasMore && !page.cursor) throw new Error('Vercel Blob returned another page without a cursor.');
        blobCursor = page.hasMore ? page.cursor : undefined;
      } while (blobCursor);
      for (let index = 0; index < expiredBlobUrls.length; index += 100) {
        await deleteLegacyBlobs(expiredBlobUrls.slice(index, index + 100));
      }
      deletedLegacyBlobs = expiredBlobUrls.length;
    }

    console.info(JSON.stringify({
      event: 'b2_retention_cleanup',
      listPages,
      scannedObjects,
      deletedObjects: expiredKeys.length,
      deletedLegacyBlobs,
      cacheRetentionDays: 3,
      projectRetentionDays: 7,
    }));
    return Response.json({
      deletedObjects: expiredKeys.length,
      deletedLegacyBlobs,
      retainedActiveFiles: activeKeys.size,
      cacheRetentionDays: 3,
      projectRetentionDays: 7,
    }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Backblaze B2 cleanup failed.';
    console.error(`[b2-retention-cleanup] ${message}`);
    return Response.json({ error: message }, { status: 500 });
  }
}
