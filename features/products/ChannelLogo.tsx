'use client';

import { useState } from 'react';
import { getChannel } from '@/features/products/registry';

export default function ChannelLogo({ channelId, className = '' }: { channelId: string; className?: string }) {
  const channel = getChannel(channelId);
  const [imageFailed, setImageFailed] = useState(false);

  if (!channel || imageFailed) {
    return <span className={`channel-logo channel-logo-fallback ${className}`} aria-hidden="true">{channel?.name.split(' ').map(word => word[0]).join('') || '?'}</span>;
  }

  return <img
    className={`channel-logo ${className}`}
    src={`https://unavatar.io/youtube/${encodeURIComponent(channel.handle)}`}
    alt=""
    aria-hidden="true"
    onError={() => setImageFailed(true)}
  />;
}
