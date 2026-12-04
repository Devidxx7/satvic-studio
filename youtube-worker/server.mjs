import { createServer } from 'node:http';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { Transform, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const PORT = Number(process.env.PORT || 8787);
const TOKEN = process.env.YOUTUBE_WORKER_TOKEN?.trim();
const PROFILES_ROOT = path.resolve(process.env.YOUTUBE_PROFILE_DIR || './data/profiles');
const JOBS_ROOT = path.resolve(process.env.YOUTUBE_JOBS_DIR || './data/jobs');
const CHANNELS = new Set(['satvic-movement', 'satvic-yoga', 'satvic-youth', 'satvic-food']);
const jobs = new Map();
const channelLocks = new Set();
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_ASSET_BYTES = 700 * 1024 * 1024;

if (!TOKEN || TOKEN.length < 32) throw new Error('Set YOUTUBE_WORKER_TOKEN to a random secret with at least 32 characters.');

function isAuthorized(request) {
  const supplied = request.headers.authorization?.replace(/^Bearer\s+/i, '') || '';
  const expected = Buffer.from(TOKEN);
  const actual = Buffer.from(supplied);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function json(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('Request body is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('Request body must be valid JSON.');
  }
}

function validVideoId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{11}$/.test(value);
}

function validLanguage(value) {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z -]{1,39}$/.test(value);
}

function validAssetUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    const expectedHost = process.env.B2_S3_ENDPOINT ? new URL(process.env.B2_S3_ENDPOINT).hostname : '';
    return url.protocol === 'https:' && expectedHost && url.hostname === expectedHost;
  } catch {
    return false;
  }
}

function profilePath(channelId) {
  if (!CHANNELS.has(channelId)) throw new Error('Choose a valid Satvic channel.');
  return path.join(PROFILES_ROOT, channelId);
}

async function loadChannel(channelId) {
  const root = profilePath(channelId);
  const config = JSON.parse(await readFile(path.join(root, 'satvic-channel.json'), 'utf8'));
  if (config.channelId !== channelId || !/^UC[\w-]+$/.test(config.studioChannelId)) throw new Error('The saved YouTube channel connection is invalid.');
  return { ...config, profilePath: root };
}

async function getChannelStatuses() {
  await mkdir(PROFILES_ROOT, { recursive: true, mode: 0o700 });
  return Promise.all([...CHANNELS].map(async channelId => {
    try {
      const channel = await loadChannel(channelId);
      return { channelId, connected: true, studioChannelId: channel.studioChannelId };
    } catch {
      return { channelId, connected: false };
    }
  }));
}

async function openStudio(channelId) {
  const channel = await loadChannel(channelId);
  const context = await chromium.launchPersistentContext(channel.profilePath, {
    headless: true,
    acceptDownloads: false,
  });
  const page = context.pages()[0] || await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(`https://studio.youtube.com/channel/${channel.studioChannelId}/videos/upload`, { waitUntil: 'domcontentloaded' });
  if (/accounts\.google\.com/.test(page.url())) {
    await context.close();
    throw new Error(`The YouTube login for ${channelId} expired. Reconnect it with the connect-channel command.`);
  }
  return { context, page, channel };
}

async function listVideos(channelId) {
  const { context, page } = await openStudio(channelId);
  try {
    await page.getByText('Content', { exact: true }).click();
    await page.waitForTimeout(1500);
    const videos = await page.locator('a[href*="/video/"]').evaluateAll(anchors => {
      const unique = new Map();
      for (const anchor of anchors) {
        const href = anchor.getAttribute('href') || '';
        const id = href.match(/\/video\/([A-Za-z0-9_-]{11})/)?.[1];
        if (!id || unique.has(id)) continue;
        const title = anchor.getAttribute('title')?.trim() || anchor.textContent?.trim() || '';
        const row = anchor.closest('ytcp-video-row');
        unique.set(id, { videoId: id, title: title || row?.textContent?.trim().slice(0, 180) || id });
      }
      return [...unique.values()];
    });
    if (!videos.length) throw new Error('YouTube Studio returned no videos. Confirm the attached channel has uploaded videos and try again.');
    return videos.slice(0, 100);
  } finally {
    await context.close();
  }
}

async function downloadAsset(url, destination, extension) {
  if (!validAssetUrl(url)) throw new Error('An upload asset URL is not a trusted HTTPS Backblaze URL.');
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`Downloading a publishing asset failed (${response.status}).`);
  const expectedSize = Number(response.headers.get('content-length'));
  if (Number.isFinite(expectedSize) && expectedSize > MAX_ASSET_BYTES) throw new Error('A publishing asset is larger than the 700 MB limit.');
  const file = path.join(destination, `${randomUUID()}.${extension}`);
  let bytes = 0;
  const sizeLimit = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      callback(bytes > MAX_ASSET_BYTES ? new Error('A publishing asset is larger than the 700 MB limit.') : null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), sizeLimit, createWriteStream(file, { mode: 0o600, flags: 'wx' }));
  if (!bytes) throw new Error('A publishing asset is empty.');
  return file;
}

async function clickAddForSection(page, row, sectionName, filePath) {
  const section = row.getByText(sectionName, { exact: true }).locator('xpath=..');
  await section.getByRole('button', { name: /^add$/i }).click();
  const fileInput = page.locator('input[type="file"]').last();
  await fileInput.setInputFiles(filePath);
  await page.getByRole('button', { name: /^publish$/i }).last().click();
  await page.getByText(/published|processing|upload complete/i).waitFor({ state: 'visible', timeout: 120_000 }).catch(() => undefined);
}

async function ensureLanguage(page, language) {
  const existing = page.getByRole('row').filter({ hasText: language }).first();
  if (await existing.count()) return existing;
  await page.getByRole('button', { name: /add language/i }).click();
  await page.getByText(language, { exact: true }).last().click();
  return page.getByRole('row').filter({ hasText: language }).first();
}

async function publishTrackSet(task, directory) {
  const { context, page, channel } = await openStudio(task.channelId);
  try {
    await page.getByText('Languages', { exact: true }).click();
    await page.getByText(task.videoTitle, { exact: false }).first().click();
    await page.getByRole('button', { name: /add language/i }).waitFor({ state: 'visible' });

    for (const track of task.tracks) {
      if (!validLanguage(track.language) || !validAssetUrl(track.audioUrl) || !validAssetUrl(track.subtitleUrl)) {
        throw new Error(`The ${track.language || 'unknown'} language has an invalid audio or subtitle asset.`);
      }
      const row = await ensureLanguage(page, track.language);
      const audioFile = await downloadAsset(track.audioUrl, directory, 'wav');
      const subtitleFile = await downloadAsset(track.subtitleUrl, directory, 'srt');
      await clickAddForSection(page, row, 'Dub', audioFile);
      await clickAddForSection(page, row, 'Subtitles', subtitleFile);
      await rm(audioFile, { force: true });
      await rm(subtitleFile, { force: true });
    }
    return { videoId: task.videoId, videoTitle: task.videoTitle, status: 'completed', languages: task.tracks.map(track => track.language) };
  } finally {
    await context.close();
  }
}

async function persistJob(job) {
  await mkdir(JOBS_ROOT, { recursive: true, mode: 0o700 });
  const { tasks: _tasks, ...publicJob } = job;
  await writeFile(path.join(JOBS_ROOT, `${job.id}.json`), JSON.stringify(publicJob, null, 2), { mode: 0o600 });
}

function publicJob(job) {
  const { tasks: _tasks, ...result } = job;
  return result;
}

async function runJob(job) {
  let workingDirectory;
  try {
    workingDirectory = await mkdtemp(path.join(os.tmpdir(), 'satvic-youtube-'));
    job.status = 'running';
    job.startedAt = new Date().toISOString();
    await persistJob(job);
    const results = [];
    for (const task of job.tasks) {
      try {
        results.push(await publishTrackSet({ ...task, channelId: job.channelId }, workingDirectory));
      } catch (error) {
        results.push({ videoId: task.videoId, videoTitle: task.videoTitle, status: 'failed', error: error instanceof Error ? error.message : 'YouTube Studio upload failed.' });
      }
      job.results = results;
      job.progress = Math.round((results.length / job.tasks.length) * 100);
      await persistJob(job);
    }
    job.status = results.every(result => result.status === 'completed') ? 'completed' : results.some(result => result.status === 'completed') ? 'partial' : 'failed';
    job.completedAt = new Date().toISOString();
  } catch (error) {
    job.status = 'failed';
    job.error = error instanceof Error ? error.message : 'YouTube Studio upload failed.';
    job.completedAt = new Date().toISOString();
  } finally {
    job.tasks = [];
    channelLocks.delete(job.channelId);
    if (workingDirectory) await rm(workingDirectory, { recursive: true, force: true });
    await persistJob(job).catch(error => console.error(`[youtube-worker] Could not persist publish status: ${error.message}`));
  }
}

async function handle(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  if (request.method === 'GET' && url.pathname === '/health') return json(response, 200, { ok: true });
  if (!isAuthorized(request)) return json(response, 401, { error: 'Unauthorized.' });
  if (request.method === 'GET' && url.pathname === '/channels') return json(response, 200, { channels: await getChannelStatuses() });
  if (request.method === 'GET' && url.pathname === '/videos') {
    const channelId = url.searchParams.get('channelId');
    if (!CHANNELS.has(channelId)) return json(response, 400, { error: 'Choose a valid channel.' });
    return json(response, 200, { videos: await listVideos(channelId) });
  }
  if (request.method === 'POST' && url.pathname === '/publish') {
    const body = await readJson(request);
    const { channelId, tasks } = body || {};
    const jobId = typeof body.jobId === 'string' && /^[0-9a-f-]{36}$/i.test(body.jobId) ? body.jobId : randomUUID();
    if (!CHANNELS.has(channelId) || !Array.isArray(tasks) || !tasks.length || tasks.length > 30) return json(response, 400, { error: 'Choose a valid channel and one or more source videos.' });
    if (channelLocks.has(channelId)) return json(response, 409, { error: 'A YouTube publish job is already running for this channel.' });
    if (jobs.has(jobId)) return json(response, 409, { error: 'This YouTube publish request has already been submitted.' });
    await loadChannel(channelId);
    for (const task of tasks) {
      if (!validVideoId(task.videoId) || typeof task.videoTitle !== 'string' || !task.videoTitle.trim() || !Array.isArray(task.tracks) || !task.tracks.length || task.tracks.length > 12) {
        return json(response, 400, { error: 'A source video or language track is invalid.' });
      }
      for (const track of task.tracks) {
        if (!validLanguage(track.language) || !validAssetUrl(track.audioUrl) || !validAssetUrl(track.subtitleUrl)) return json(response, 400, { error: 'Every language needs a valid audio and subtitle asset.' });
      }
    }
    const job = { id: jobId, channelId, status: 'queued', progress: 0, results: [], createdAt: new Date().toISOString(), tasks };
    channelLocks.add(channelId);
    jobs.set(job.id, job);
    try {
      await persistJob(job);
    } catch (error) {
      jobs.delete(job.id);
      channelLocks.delete(channelId);
      throw error;
    }
    void runJob(job);
    return json(response, 202, { jobId: job.id, status: job.status });
  }
  const jobMatch = url.pathname.match(/^\/publish\/([0-9a-f-]{36})$/i);
  if (request.method === 'GET' && jobMatch) {
    const job = jobs.get(jobMatch[1]) || JSON.parse(await readFile(path.join(JOBS_ROOT, `${jobMatch[1]}.json`), 'utf8').catch(() => 'null'));
    if (!job) return json(response, 404, { error: 'Publish job not found.' });
    return json(response, 200, publicJob(job));
  }
  return json(response, 404, { error: 'Route not found.' });
}

await mkdir(PROFILES_ROOT, { recursive: true, mode: 0o700 });
await mkdir(JOBS_ROOT, { recursive: true, mode: 0o700 });
for (const name of await readdir(JOBS_ROOT).catch(() => [])) {
  if (!name.endsWith('.json')) continue;
  const file = path.join(JOBS_ROOT, name);
  try {
    const previous = JSON.parse(await readFile(file, 'utf8'));
    if (['queued', 'running'].includes(previous.status)) {
      previous.status = 'failed';
      previous.error = 'The worker restarted before this upload finished. Retry the publish from Satvic Studio.';
      previous.completedAt = new Date().toISOString();
      await writeFile(file, JSON.stringify(previous, null, 2), { mode: 0o600 });
    }
  } catch {
    console.error(`Ignoring unreadable worker job record: ${name}`);
  }
}

createServer((request, response) => {
  void handle(request, response).catch(error => {
    const message = error instanceof Error ? error.message : 'The YouTube worker request failed.';
    console.error(`[youtube-worker] ${message}`);
    if (!response.headersSent) json(response, 500, { error: message });
    else response.destroy();
  });
}).listen(PORT, '0.0.0.0', () => {
  console.info(`Satvic YouTube worker listening on port ${PORT}`);
});
