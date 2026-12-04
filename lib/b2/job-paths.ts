import type { ChannelId } from '@/features/products/registry';

export function channelB2Prefix(userId: string, channelId: ChannelId) {
  return `satvic-studio/${userId}/${channelId}/`;
}

export function channelB2JobPrefix(userId: string, channelId: ChannelId, jobId: string) {
  return `${channelB2Prefix(userId, channelId)}jobs/${jobId}/`;
}

export function isChannelB2Key(key: string, userId: string, channelId: ChannelId) {
  return key.startsWith(channelB2Prefix(userId, channelId))
    && !key.split('/').some(part => part === '.' || part === '..')
    && !key.includes('\\');
}
