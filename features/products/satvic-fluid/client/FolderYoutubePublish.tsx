'use client';

import { useState } from 'react';
import { AlertCircle, CheckCircle2, Clipboard, LoaderCircle, RefreshCw, X, Youtube } from 'lucide-react';
import { withChannelId } from '@/lib/products/channel-scope';
import type { ChannelId } from '@/features/products/registry';

type PublishProject = {
  title: string;
  target: string;
  status: string;
  jobId?: string;
  sarvamJobId?: string | null;
  workflowMode?: 'sarvam' | 'review';
  reviewed?: boolean;
};
type YoutubeVideo = { videoId: string; title: string };
type PublishResult = { videoId: string; videoTitle: string; status: string; error?: string; languages?: string[] };
type SourceGroup = { sarvamJobId: string; title: string; languages: string[]; projects: PublishProject[] };

function sourceGroups(projects: PublishProject[]): SourceGroup[] {
  const grouped = new Map<string, SourceGroup>();
  for (const project of projects) {
    const key = project.sarvamJobId || `missing:${project.jobId || project.title}`;
    const group = grouped.get(key) || {
      sarvamJobId: project.sarvamJobId || '',
      title: project.title,
      languages: [],
      projects: [],
    };
    group.projects.push(project);
    group.languages.push(project.target);
    grouped.set(key, group);
  }
  return [...grouped.values()];
}

export default function FolderYoutubePublish({
  folderId,
  channelId,
  projects,
}: {
  folderId: string;
  channelId: ChannelId;
  projects: PublishProject[];
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [connected, setConnected] = useState(false);
  const [videos, setVideos] = useState<YoutubeVideo[]>([]);
  const [selectedVideos, setSelectedVideos] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [publishProgress, setPublishProgress] = useState<number | null>(null);
  const [publishResults, setPublishResults] = useState<PublishResult[]>([]);
  const [currentPublishId, setCurrentPublishId] = useState('');
  const [copyLabel, setCopyLabel] = useState('Copy setup command');
  const groups = sourceGroups(projects);
  const notReady = projects.filter(project => !project.reviewed || project.status === 'In progress' || project.workflowMode !== 'sarvam' || !project.sarvamJobId);
  const ready = projects.length > 0 && notReady.length === 0;
  const setupCommand = `npm --prefix youtube-worker run connect-channel -- ${channelId}`;

  async function loadYouTubeVideos() {
    setError('');
    setMessage('');
    setLoading(true);
    try {
      const channelResponse = await fetch(withChannelId('/api/youtube/channels', channelId), { cache: 'no-store' });
      const channelBody = await channelResponse.json().catch(() => ({}));
      if (!channelResponse.ok) throw new Error(channelBody.error || 'Could not check the connected YouTube channel.');
      const isConnected = Array.isArray(channelBody.channels)
        && channelBody.channels.some((item: { channelId?: string; connected?: boolean }) => item.channelId === channelId && item.connected);
      setConnected(isConnected);
      if (!isConnected) {
        setVideos([]);
        return;
      }
      const videoResponse = await fetch(withChannelId('/api/youtube/videos', channelId), { cache: 'no-store' });
      const videoBody = await videoResponse.json().catch(() => ({}));
      if (!videoResponse.ok) throw new Error(videoBody.error || 'Could not load videos from YouTube Studio.');
      setVideos(Array.isArray(videoBody.videos) ? videoBody.videos : []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load YouTube videos.');
    } finally {
      setLoading(false);
    }
  }

  async function openDialog() {
    setOpen(true);
    setSelectedVideos({});
    setPublishProgress(null);
    setPublishResults([]);
    setMessage(currentPublishId ? 'A publish operation was started earlier. Refresh its status below.' : '');
    await loadYouTubeVideos();
  }

  async function copySetupCommand() {
    try {
      await navigator.clipboard.writeText(setupCommand);
      setCopyLabel('Copied');
    } catch {
      setCopyLabel('Copy unavailable');
    }
    window.setTimeout(() => setCopyLabel('Copy setup command'), 1800);
  }

  async function submitPublish() {
    if (!ready) {
      setError('Mark every dub in this folder Ready before publishing.');
      return;
    }
    if (groups.some(group => !selectedVideos[group.sarvamJobId])) {
      setError('Choose the matching existing YouTube video for every source video.');
      return;
    }
    const videoMappings = groups.map(group => ({ sarvamJobId: group.sarvamJobId, videoId: selectedVideos[group.sarvamJobId] }));
    setLoading(true);
    setError('');
    setMessage('Checking every Ready status and fetching Sarvam’s latest audio and SRT exports…');
    try {
      let accepted: { publishId?: string; status?: string } | null = null;
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const response = await fetch(withChannelId('/api/youtube/publish', channelId), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ folderId, videoMappings }),
        });
        const body = await response.json().catch(() => ({}));
        if (response.status === 202 && body.status === 'preparing') {
          setMessage(body.error || 'Sarvam is refreshing the latest exports. Checking again shortly…');
          await new Promise(resolve => window.setTimeout(resolve, 10_000));
          continue;
        }
        if (!response.ok) throw new Error(body.error || 'Could not start YouTube publishing.');
        if (typeof body.publishId !== 'string') throw new Error('YouTube worker did not return a publish request ID.');
        accepted = body;
        break;
      }
      if (!accepted?.publishId) {
        setMessage('Sarvam is still refreshing its exports. Leave the projects Ready and click Publish again when the refresh has finished.');
        return;
      }
      setMessage('Uploading the audio tracks and subtitles in YouTube Studio…');
      setCurrentPublishId(accepted.publishId);
      for (let attempt = 0; attempt < 180; attempt += 1) {
        const response = await fetch(withChannelId(`/api/youtube/publish/${encodeURIComponent(accepted.publishId)}`, channelId), { cache: 'no-store' });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || 'Could not read the YouTube publishing status.');
        setPublishProgress(Number.isFinite(body.progress) ? body.progress : 0);
        setPublishResults(Array.isArray(body.results) ? body.results : []);
        if (['completed', 'partial', 'failed'].includes(body.status)) {
          if (body.status === 'completed') setMessage('All language audio tracks and subtitles were added to the selected YouTube videos.');
          else if (body.status === 'partial') setMessage('Some videos were published. Review the per-video results below before retrying.');
          else setError(body.error_message || 'YouTube Studio could not publish the language tracks.');
          return;
        }
        await new Promise(resolve => window.setTimeout(resolve, 5000));
      }
      setMessage('Publishing is still running on the worker. Refresh its status here later.');
    } catch (publishError) {
      setError(publishError instanceof Error ? publishError.message : 'Could not publish to YouTube.');
    } finally {
      setLoading(false);
    }
  }

  async function refreshPublishStatus() {
    if (!currentPublishId) return;
    setLoading(true);
    setError('');
    try {
      const response = await fetch(withChannelId(`/api/youtube/publish/${encodeURIComponent(currentPublishId)}`, channelId), { cache: 'no-store' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not read the YouTube publishing status.');
      setPublishProgress(Number.isFinite(body.progress) ? body.progress : 0);
      setPublishResults(Array.isArray(body.results) ? body.results : []);
      if (body.status === 'completed') setMessage('All language audio tracks and subtitles were added to the selected YouTube videos.');
      else if (body.status === 'partial') setMessage('Some videos were published. Review the per-video results below before retrying.');
      else if (body.status === 'failed') setError(body.error_message || 'YouTube Studio could not publish the language tracks.');
      else setMessage('YouTube Studio is still processing the audio and subtitle uploads.');
    } catch (statusError) {
      setError(statusError instanceof Error ? statusError.message : 'Could not read publishing status.');
    } finally {
      setLoading(false);
    }
  }

  return <>
    <button type="button" className="folder-youtube-publish-trigger" onClick={() => void openDialog()} disabled={!folderId}>
      <Youtube size={15}/> Publish to YouTube
    </button>
    {open && <div className="youtube-publish-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !loading) setOpen(false); }}>
      <section className="youtube-publish-dialog" role="dialog" aria-modal="true" aria-labelledby="youtube-publish-title">
        <header className="youtube-publish-heading">
          <div><span className="section-kicker">EXISTING YOUTUBE VIDEOS</span><h2 id="youtube-publish-title">Publish language tracks</h2><p>This adds Sarvam audio and SRT tracks to your existing videos. It does not upload a new video or change privacy.</p></div>
          <button type="button" className="youtube-publish-close" aria-label="Close" disabled={loading} onClick={() => setOpen(false)}><X size={18}/></button>
        </header>
        {process.env.NODE_ENV === 'development' && <p className="youtube-publish-dev-note">Development mode — publishing is handled by the configured YouTube Studio worker.</p>}
        {!ready && <div className="youtube-publish-alert"><AlertCircle size={16}/><span>Every dub in this folder must be marked Ready. {notReady.length} project{notReady.length === 1 ? ' is' : 's are'} not Ready.</span></div>}
        {!connected && !loading && <div className="youtube-publish-setup">
          <h3>Attach this YouTube channel</h3>
          <p>Run this command on the VPS worker, sign in to Google in the browser it opens, and select the matching YouTube channel. The login profile stays on that server; it is not saved to B2 or Vercel.</p>
          <code>{setupCommand}</code>
          <button type="button" className="secondary-btn" onClick={() => void copySetupCommand()}><Clipboard size={14}/>{copyLabel}</button>
        </div>}
        {connected && <div className="youtube-publish-groups">
          {groups.map(group => <label className="youtube-publish-group" key={group.sarvamJobId || group.title}>
            <span><b>{group.title}</b><small>{group.languages.join(' · ')}</small></span>
            <select value={selectedVideos[group.sarvamJobId] || ''} onChange={event => setSelectedVideos(current => ({ ...current, [group.sarvamJobId]: event.target.value }))} disabled={loading}>
              <option value="">Select its existing YouTube video</option>
              {videos.map(video => <option value={video.videoId} key={video.videoId}>{video.title}</option>)}
            </select>
          </label>)}
          <button type="button" className="secondary-btn youtube-publish-refresh" onClick={() => void loadYouTubeVideos()} disabled={loading}><RefreshCw size={14}/> Refresh YouTube videos</button>
        </div>}
        {message && <div className="youtube-publish-status" role="status">{publishProgress !== null && <span>{publishProgress}%</span>}{message}</div>}
        {error && <div className="youtube-publish-alert" role="alert"><AlertCircle size={16}/><span>{error}</span></div>}
        {publishResults.length > 0 && <div className="youtube-publish-results" aria-label="Publishing results">
          {publishResults.map(result => <div key={result.videoId} className={`youtube-publish-result ${result.status}`}>
            {result.status === 'completed' ? <CheckCircle2 size={15}/> : <AlertCircle size={15}/>}
            <span><b>{result.videoTitle}</b><small>{result.status === 'completed' ? `${result.languages?.join(' · ') || 'Language tracks'} published` : result.error || 'Publishing failed'}</small></span>
          </div>)}
        </div>}
        {currentPublishId && !loading && <button type="button" className="youtube-publish-refresh" onClick={() => void refreshPublishStatus()}><RefreshCw size={14}/> Refresh publish status</button>}
        {connected && <footer className="youtube-publish-actions">
          <button type="button" className="secondary-btn" disabled={loading} onClick={() => setOpen(false)}>Cancel</button>
          <button type="button" className="primary-btn" disabled={loading || !ready || !groups.length || videos.length === 0 || groups.some(group => !selectedVideos[group.sarvamJobId])} onClick={() => void submitPublish()}>
            {loading ? <><LoaderCircle size={15} className="spin"/> Publishing…</> : <><Youtube size={15}/> Confirm and publish</>}
          </button>
        </footer>}
        {loading && <div className="youtube-publish-loading"><LoaderCircle size={16} className="spin"/> Do not close this window while the latest Sarvam exports are being prepared.</div>}
      </section>
    </div>}
  </>;
}
