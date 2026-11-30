import { isChannelId, type ChannelId } from '@/features/products/registry';

export const DEFAULT_CHANNEL_ID: ChannelId = 'satvic-movement';

export function channelIdFromUrl(url: URL): ChannelId | null {
  const channelId = url.searchParams.get('channelId');
  return isChannelId(channelId) ? channelId : null;
}

export function channelJobPrefix(userId: string, channelId: ChannelId): string {
  return `satvic-users/${userId}/${channelId}/satvic-jobs/`;
}

export function channelJobPath(userId: string, channelId: ChannelId, filename: string): string {
  return `${channelJobPrefix(userId, channelId)}${filename}`;
}

export function legacyMainJobPrefix(userId: string, channelId: ChannelId): string | null {
  return channelId === DEFAULT_CHANNEL_ID ? `satvic-users/${userId}/satvic-jobs/` : null;
}

export function isChannelJobBlobUrl(blobUrl: string, userId: string, channelId: ChannelId): boolean {
  try {
    const url = new URL(blobUrl);
    const pathname = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const legacyPrefix = legacyMainJobPrefix(userId, channelId);
    return url.protocol === 'https:'
      && url.hostname.endsWith('.blob.vercel-storage.com')
      && (pathname.startsWith(channelJobPrefix(userId, channelId)) || Boolean(legacyPrefix && pathname.startsWith(legacyPrefix)));
  } catch {
    return false;
  }
}

export function withChannelId(path: string, channelId: ChannelId): string {
  return `${path}${path.includes('?') ? '&' : '?'}channelId=${encodeURIComponent(channelId)}`;
}
