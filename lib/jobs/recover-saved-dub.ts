import { list } from '@vercel/blob';
import { channelJobPrefix, legacyMainJobPrefix } from '../products/channel-scope';
import type { ChannelId } from '../../features/products/registry';

type RecoverSavedDubInput = {
  userId: string;
  channelId: ChannelId;
  jobId: string;
  originalBlobUrl: string | null;
  updatedAt?: string | null;
};

/** Recover a private dub URL for old jobs whose workflow result was not saved. */
export async function recoverSavedDubForJob({ userId, channelId, jobId, originalBlobUrl, updatedAt }: RecoverSavedDubInput) {
  const prefixes = [channelJobPrefix(userId, channelId), legacyMainJobPrefix(userId, channelId)].filter((prefix): prefix is string => Boolean(prefix));
  const candidates: Array<{ url: string; pathname: string; uploadedAt: Date }> = [];
  let sourceUploadedAt: Date | null = null;

  for (const prefix of prefixes) {
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, limit: 1000, cursor });
      for (const blob of page.blobs) {
        if (originalBlobUrl && blob.url === originalBlobUrl) sourceUploadedAt = blob.uploadedAt;
        if (!/-dub(?:-[^/]+)?\.mp4$/i.test(blob.pathname)) continue;
        candidates.push({ url: blob.url, pathname: blob.pathname, uploadedAt: blob.uploadedAt });
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  }

  const exact = candidates.filter(blob => prefixes.some(prefix => blob.pathname.startsWith(`${prefix}${jobId}-dub`)));
  if (exact.length === 1) return exact[0].url;
  if (exact.length > 1) return null;
  if (!sourceUploadedAt) return null;

  const failureTime = updatedAt ? Date.parse(updatedAt) : Date.now();
  const sourceTime = sourceUploadedAt.getTime();
  const nearFailure = candidates.filter(blob => {
    const time = blob.uploadedAt.getTime();
    return time >= sourceTime && time <= failureTime + 60_000;
  });
  return nearFailure.length === 1 ? nearFailure[0].url : null;
}
