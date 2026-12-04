import { createHash } from 'node:crypto';
import { DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { NextResponse } from 'next/server';
import { createClient } from '../../../../../lib/supabase/server';
import { isChannelId } from '../../../../../features/products/registry';
import { getB2Client, getB2Config } from '../../../../../lib/b2/client';
import { channelB2Prefix, isChannelB2Key } from '../../../../../lib/b2/job-paths';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function DELETE(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Sign in before deleting an uploaded source.' }, { status: 401 });
    const body = await request.json() as { originalB2Key?: unknown; channelId?: unknown };
    if (typeof body.originalB2Key !== 'string' || !isChannelId(body.channelId)) {
      return NextResponse.json({ error: 'The temporary B2 source key is missing.' }, { status: 400 });
    }
    const channelId = body.channelId;
    const sourceKey = body.originalB2Key;
    if (!isChannelB2Key(sourceKey, user.id, channelId)) {
      return NextResponse.json({ error: 'That source upload does not belong to this channel.' }, { status: 403 });
    }
    const { data: referencedJob, error: lookupError } = await supabase
      .from('qa_jobs')
      .select('id')
      .eq('user_id', user.id)
      .eq('channel_id', channelId)
      .eq('original_b2_key', sourceKey)
      .limit(1)
      .maybeSingle();
    if (lookupError) throw lookupError;
    if (referencedJob) {
      return NextResponse.json({ error: 'This source is already attached to a saved job and was kept.' }, { status: 409 });
    }

    const config = getB2Config();
    const client = getB2Client();
    const fingerprint = createHash('sha256').update(sourceKey).digest('hex');
    const cachePrefix = `${channelB2Prefix(user.id, channelId)}cache/${fingerprint}/`;
    const keys = [sourceKey];
    let continuationToken: string | undefined;
    do {
      const page = await client.send(new ListObjectsV2Command({
        Bucket: config.bucket,
        Prefix: cachePrefix,
        ContinuationToken: continuationToken,
      }));
      keys.push(...(page.Contents || []).flatMap(object => object.Key ? [object.Key] : []));
      if (page.IsTruncated && !page.NextContinuationToken) throw new Error('Backblaze returned another page without a continuation token.');
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (continuationToken);
    if (keys.length) {
      const deleted = await client.send(new DeleteObjectsCommand({
        Bucket: config.bucket,
        Delete: { Objects: [...new Set(keys)].map(Key => ({ Key })), Quiet: true },
      }));
      if (deleted.Errors?.length) throw new Error(`Backblaze did not delete ${deleted.Errors.length} temporary source/cache file(s).`);
    }
    return NextResponse.json({ deleted: true }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not delete the temporary source upload.';
    console.error(`[api/jobs/speakers/cancel] ${message}`);
    return NextResponse.json({ error: message }, { status: 500, headers: { 'cache-control': 'no-store' } });
  }
}
