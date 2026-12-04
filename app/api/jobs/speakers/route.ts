import { createHash } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { NextResponse } from 'next/server';
import ffmpegPath from 'ffmpeg-static';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createClient } from '../../../../lib/supabase/server';
import { parseDeepgramDiarization, type SpeakerDiarization } from '../../../../lib/qa/speaker-diarization';
import { isChannelId } from '../../../../features/products/registry';
import { getB2Client, getB2Config } from '../../../../lib/b2/client';
import { channelB2Prefix, isChannelB2Key } from '../../../../lib/b2/job-paths';

export const runtime = 'nodejs';
export const maxDuration = 120;

type Json = Record<string, any>;

const deepgramLanguageCodes: Record<string, string> = {
  English: 'en-IN',
  Hindi: 'hi',
  Bengali: 'bn',
  Gujarati: 'gu',
  Kannada: 'kn',
  Marathi: 'mr',
  Malayalam: 'ml',
  Odia: 'or',
  Punjabi: 'pa',
  Tamil: 'ta',
  Telugu: 'te',
  Assamese: 'as',
  Urdu: 'ur',
  Sanskrit: 'sa',
  Nepali: 'ne',
};

type ProviderOutcome = {
  result: (SpeakerDiarization & { model: string }) | null;
  error: string | null;
};

function deepgramProviderError(payload: Json): string {
  return payload?.err_msg || payload?.message || payload?.err_code || 'Deepgram returned no error details.';
}

async function providerOutcome(detect: () => Promise<SpeakerDiarization & { model: string }>): Promise<ProviderOutcome> {
  try {
    return { result: await detect(), error: null };
  } catch (error) {
    return { result: null, error: error instanceof Error ? error.message : 'Speaker diarization failed.' };
  }
}

async function extractAudio(stream: ReadableStream<Uint8Array>, extension: string) {
  const executable = ffmpegPath;
  if (!executable) throw new Error('The bundled FFmpeg executable is unavailable.');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'satvic-speaker-count-'));
  const inputPath = path.join(directory, `source${extension}`);
  const audioPath = path.join(directory, 'source-audio.mp3');
  try {
    await pipeline(
      Readable.fromWeb(stream as import('node:stream/web').ReadableStream<Uint8Array>),
      createWriteStream(inputPath),
    );
    let diagnostic = '';
    await new Promise<void>((resolve, reject) => {
      const child = spawn(executable, [
        '-nostdin', '-y', '-i', inputPath, '-map', '0:a:0', '-vn',
        '-ac', '2', '-ar', '24000', '-b:a', '64k', '-f', 'mp3', audioPath,
      ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      child.stderr?.on('data', chunk => { diagnostic = `${diagnostic}${chunk}`.slice(-2000); });
      child.once('error', reject);
      child.once('close', code => code === 0
        ? resolve()
        : reject(new Error(/matches no streams/i.test(diagnostic)
          ? 'No audio track was found in the source video.'
          : `Could not prepare source audio for speaker detection. ${diagnostic.trim().split('\n').slice(-2).join(' ')}`)));
    });
    const audio = await readFile(audioPath);
    if (!audio.length) throw new Error('Audio extraction created an empty file.');
    return audio;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function detectWithDeepgram(audio: Buffer, sourceLanguage: string): Promise<SpeakerDiarization & { model: string }> {
  const key = process.env.DEEPGRAM_API_KEY?.trim();
  if (!key) throw new Error('DEEPGRAM_API_KEY is missing for Deepgram speaker detection.');
  const language = deepgramLanguageCodes[sourceLanguage];
  if (!language) throw new Error(`Deepgram Nova-3 does not have a configured language mapping for ${sourceLanguage}.`);

  const endpoint = new URL('https://api.deepgram.com/v1/listen');
  endpoint.searchParams.set('model', 'nova-3');
  endpoint.searchParams.set('language', language);
  endpoint.searchParams.set('diarize_model', 'latest');
  endpoint.searchParams.set('utterances', 'true');
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Token ${key}`,
      'Content-Type': 'audio/mpeg',
    },
    body: Uint8Array.from(audio),
    cache: 'no-store',
    signal: AbortSignal.timeout(55_000),
  });
  const payload = await response.json().catch(() => ({})) as Json;
  if (!response.ok) {
    throw new Error(`Deepgram speaker detection failed (${response.status}): ${deepgramProviderError(payload)}`);
  }
  const parsed = parseDeepgramDiarization(payload);
  const arch = payload.metadata?.diarize_info?.arch;
  return { ...parsed, model: `Nova-3${typeof arch === 'string' ? ` · diarizer ${arch}` : ''}` };
}

async function readB2Object(key: string): Promise<Buffer | null> {
  try {
    const response = await getB2Client().send(new GetObjectCommand({ Bucket: getB2Config().bucket, Key: key }));
    if (!response.Body) throw new Error(`B2 object ${key} has no body.`);
    return Buffer.from(await response.Body.transformToByteArray());
  } catch (error) {
    const statusCode = typeof error === 'object' && error !== null && '$metadata' in error
      ? (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
      : undefined;
    if (statusCode === 404 || (error instanceof Error && error.name === 'NoSuchKey')) return null;
    throw error;
  }
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Sign in before detecting speakers.' }, { status: 401 });
    const body = await request.json() as Json;
    const originalB2Key = typeof body.originalB2Key === 'string' ? body.originalB2Key : '';
    const channelId = isChannelId(body.channelId) ? body.channelId : null;
    if (!channelId) return NextResponse.json({ error: 'Choose a valid channel.' }, { status: 400 });
    const sourceLanguage = typeof body.sourceLanguage === 'string' ? body.sourceLanguage : '';
    if (!originalB2Key) return NextResponse.json({ error: 'Upload the source video before detecting speakers.' }, { status: 400 });
    if (!isChannelB2Key(originalB2Key, user.id, channelId)) return NextResponse.json({ error: 'That source video does not belong to this channel.' }, { status: 403 });

    const b2 = getB2Client();
    const bucket = getB2Config().bucket;
    const fingerprint = createHash('sha256').update(originalB2Key).digest('hex');
    const cachePrefix = `${channelB2Prefix(user.id, channelId)}cache/${fingerprint}/`;
    const languageCacheKey = sourceLanguage.toLowerCase().replace(/[^\w-]+/g, '-');
    const speakerCacheKey = `${cachePrefix}deepgram-speakers-${languageCacheKey}.json`;
    const cachedSpeakers = await readB2Object(speakerCacheKey);
    if (cachedSpeakers) {
      const deepgram = JSON.parse(cachedSpeakers.toString('utf8')) as ProviderOutcome;
      return NextResponse.json({ deepgram }, { headers: { 'cache-control': 'no-store' } });
    }

    let audio = await readB2Object(`${cachePrefix}source-audio.mp3`);
    if (!audio) {
      const source = await b2.send(new GetObjectCommand({ Bucket: bucket, Key: originalB2Key })).catch(error => {
        const statusCode = typeof error === 'object' && error !== null && '$metadata' in error
          ? (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
          : undefined;
        if (statusCode === 404 || (error instanceof Error && error.name === 'NoSuchKey')) return null;
        throw error;
      });
      if (!source || !source.Body) return NextResponse.json({ error: 'The uploaded source video is no longer available in your B2 account.' }, { status: 404 });
      const extension = path.extname(originalB2Key).toLowerCase();
      const supportedExtension = /^\.(mp4|mov|mkv|avi|webm|m4v|mp3|wav|m4a)$/.test(extension) ? extension : '.mp4';
      audio = await extractAudio(source.Body.transformToWebStream(), supportedExtension);
      await b2.send(new PutObjectCommand({
        Bucket: bucket,
        Key: `${cachePrefix}source-audio.mp3`,
        Body: audio,
        ContentType: 'audio/mpeg',
      }));
    }
    const deepgram = await providerOutcome(() => detectWithDeepgram(audio, sourceLanguage));
    if (deepgram.result) {
      await b2.send(new PutObjectCommand({
        Bucket: bucket,
        Key: speakerCacheKey,
        Body: JSON.stringify(deepgram),
        ContentType: 'application/json',
      }));
    }
    return NextResponse.json({ deepgram }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not detect speakers from the source audio with Deepgram.';
    console.error(`[api/jobs/speakers] ${message}`);
    return NextResponse.json({ error: message }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
}
