import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createClient } from '../../../../lib/supabase/server';
import { getB2Client, getB2Config } from '../../../../lib/b2/client';
import { isChannelId } from '../../../../features/products/registry';
import { channelB2JobPrefix, isChannelB2Key } from '../../../../lib/b2/job-paths';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_UPLOAD_BYTES = 450 * 1024 * 1024;
const PART_SIZE = 16 * 1024 * 1024;
const safeName = (value: string) => value.replace(/[^\w.-]+/g, '-').slice(-120) || 'source-video';

async function authenticatedUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return { supabase, user };
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const { user } = await authenticatedUser();
    if (!user) return Response.json({ error: 'Sign in before uploading video files.' }, { status: 401 });
    const channelId = isChannelId(body.channelId) ? body.channelId : null;
    if (!channelId) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    const config = getB2Config();
    const client = getB2Client();

    if (body.action === 'create') {
      const fileName = typeof body.fileName === 'string' ? body.fileName : '';
      const size = Number(body.size);
      const contentType = typeof body.contentType === 'string' ? body.contentType : 'application/octet-stream';
      if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_UPLOAD_BYTES) {
        return Response.json({ error: 'Each upload must be larger than zero and no more than 450 MB.' }, { status: 413 });
      }
      if (!/^(video|audio)\/[\w.+-]+$|^application\/octet-stream$/.test(contentType)) {
        return Response.json({ error: 'Choose a supported video or audio file.' }, { status: 400 });
      }
      const jobId = crypto.randomUUID();
      const key = `${channelB2JobPrefix(user.id, channelId, jobId)}source/${safeName(fileName)}`;
      const created = await client.send(new CreateMultipartUploadCommand({
        Bucket: config.bucket,
        Key: key,
        ContentType: contentType,
      }));
      if (!created.UploadId) throw new Error('Backblaze did not return a multipart upload ID.');
      const partCount = Math.ceil(size / PART_SIZE);
      const parts = await Promise.all(Array.from({ length: partCount }, async (_, index) => {
        const partNumber = index + 1;
        const url = await getSignedUrl(client, new UploadPartCommand({
          Bucket: config.bucket,
          Key: key,
          UploadId: created.UploadId,
          PartNumber: partNumber,
        }), { expiresIn: 60 * 60 });
        return { partNumber, url };
      }));
      return Response.json({ key, uploadId: created.UploadId, partSize: PART_SIZE, parts }, { headers: { 'cache-control': 'no-store' } });
    }

    if (body.action === 'complete') {
      const key = typeof body.key === 'string' ? body.key : '';
      const uploadId = typeof body.uploadId === 'string' ? body.uploadId : '';
      const parts = Array.isArray(body.parts) ? body.parts : [];
      if (!isChannelB2Key(key, user.id, channelId) || !uploadId || !parts.length || parts.length > 10_000) {
        return Response.json({ error: 'The multipart upload details are invalid.' }, { status: 400 });
      }
      const completedParts = parts.map((part: unknown) => {
        if (!part || typeof part !== 'object') throw new Error('A multipart upload part is invalid.');
        const value = part as { partNumber?: unknown; etag?: unknown };
        if (!Number.isSafeInteger(value.partNumber) || Number(value.partNumber) < 1 || typeof value.etag !== 'string' || !value.etag) {
          throw new Error('A multipart upload part is missing its ETag or part number.');
        }
        return { PartNumber: Number(value.partNumber), ETag: value.etag };
      }).sort((left, right) => left.PartNumber - right.PartNumber);
      if (new Set(completedParts.map(part => part.PartNumber)).size !== completedParts.length) {
        return Response.json({ error: 'The multipart upload contains duplicate parts.' }, { status: 400 });
      }
      await client.send(new CompleteMultipartUploadCommand({
        Bucket: config.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: { Parts: completedParts },
      }));
      return Response.json({ key }, { headers: { 'cache-control': 'no-store' } });
    }
    return Response.json({ error: 'Choose a valid B2 upload action.' }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not upload the file to Backblaze B2.';
    console.error(`[api/b2/upload] ${message}`);
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const { user } = await authenticatedUser();
    if (!user) return Response.json({ error: 'Sign in before cancelling an upload.' }, { status: 401 });
    const channelId = isChannelId(body.channelId) ? body.channelId : null;
    const key = typeof body.key === 'string' ? body.key : '';
    const uploadId = typeof body.uploadId === 'string' ? body.uploadId : '';
    if (!channelId || !uploadId || !isChannelB2Key(key, user.id, channelId)) {
      return Response.json({ error: 'The upload to cancel is invalid.' }, { status: 400 });
    }
    await getB2Client().send(new AbortMultipartUploadCommand({
      Bucket: getB2Config().bucket,
      Key: key,
      UploadId: uploadId,
    }));
    return Response.json({ aborted: true }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not cancel the B2 upload.';
    console.error(`[api/b2/upload] ${message}`);
    return Response.json({ error: message }, { status: 500 });
  }
}
