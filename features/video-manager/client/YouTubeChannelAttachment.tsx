'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, Clipboard, RefreshCw, Youtube } from 'lucide-react';
import { getChannel, type ChannelId } from '@/features/products/registry';
import { withChannelId } from '@/lib/products/channel-scope';

type ChannelConnection = { channelId: string; connected: boolean; studioChannelId?: string };

export default function YouTubeChannelAttachment({ channelId }: { channelId: ChannelId }) {
  const [connections, setConnections] = useState<ChannelConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showSetup, setShowSetup] = useState(false);
  const [copyLabel, setCopyLabel] = useState('Copy setup command');
  const channel = getChannel(channelId);
  const connected = connections.some(item => item.channelId === channelId && item.connected);
  const setupCommand = `npm --prefix youtube-worker run connect-channel -- ${channelId}`;

  async function refresh() {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(withChannelId('/api/youtube/channels', channelId), { cache: 'no-store' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not load YouTube channel connections.');
      setConnections(Array.isArray(body.channels) ? body.channels : []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load YouTube channel connections.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void refresh(); }, [channelId]);

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(setupCommand);
      setCopyLabel('Copied');
    } catch {
      setCopyLabel('Copy unavailable');
    }
    window.setTimeout(() => setCopyLabel('Copy setup command'), 1800);
  }

  return <section className="video-manager-youtube-attachment panel" aria-label="YouTube channel connection">
    <div className="video-manager-youtube-attachment-main">
      <span className="video-manager-youtube-icon"><Youtube size={18}/></span>
      <div>
        <span className="section-kicker">YOUTUBE PUBLISHING</span>
        <h2>{channel?.name || channelId}</h2>
        <p>{loading ? 'Checking the self-hosted YouTube worker…' : connected ? 'This YouTube channel is attached and ready for publishing.' : 'Attach this channel once to publish its Sarvam language tracks.'}</p>
        {error && <small className="video-manager-youtube-error" role="alert">{error}</small>}
      </div>
      <span className={`video-manager-youtube-status${connected ? ' connected' : ''}`}>{connected ? <><CheckCircle2 size={14}/> Connected</> : 'Not connected'}</span>
    </div>
    <div className="video-manager-youtube-actions">
      <button type="button" className="secondary-btn" onClick={() => void refresh()} disabled={loading}><RefreshCw size={14}/> Refresh</button>
      <button type="button" className="secondary-btn" onClick={() => setShowSetup(current => !current)}>{showSetup ? 'Hide setup' : connected ? 'Reconnect channel' : 'Attach channel'}</button>
    </div>
    {showSetup && <div className="video-manager-youtube-setup">
      <p>Run this on the VPS where the Playwright worker is installed. Sign in in the browser it opens and leave YouTube Studio on the correct channel. The browser profile stays on that VPS, not in B2 or Vercel.</p>
      <code>{setupCommand}</code>
      <button type="button" className="secondary-btn" onClick={() => void copyCommand()}><Clipboard size={14}/>{copyLabel}</button>
    </div>}
  </section>;
}
