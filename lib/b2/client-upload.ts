import type { ChannelId } from '@/features/products/registry';

type PresignedPart = { partNumber: number; url: string };
type UploadedPart = { partNumber: number; etag: string };

async function responseJson(response: Response) {
  const body = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(body.error || `B2 upload request failed (${response.status}).`);
  return body;
}

export async function uploadFileToB2(
  file: File,
  channelId: ChannelId,
  onProgress: (percentage: number) => void,
): Promise<string> {
  const startResponse = await fetch('/api/b2/upload', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'create', channelId, fileName: file.name, size: file.size, contentType: file.type || 'application/octet-stream' }),
  });
  const upload = await responseJson(startResponse) as { key: string; uploadId: string; partSize: number; parts: PresignedPart[] };
  if (!upload.key || !upload.uploadId || !upload.partSize || !upload.parts?.length) throw new Error('Backblaze did not return valid multipart upload details.');

  const controller = new AbortController();
  const completedParts: UploadedPart[] = [];
  let nextPart = 0;
  let completedBytes = 0;
  try {
    const worker = async () => {
      while (nextPart < upload.parts.length) {
        const index = nextPart++;
        const part = upload.parts[index];
        const start = index * upload.partSize;
        const end = Math.min(file.size, start + upload.partSize);
        const response = await fetch(part.url, {
          method: 'PUT',
          body: file.slice(start, end),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Backblaze rejected upload part ${part.partNumber} (${response.status}).`);
        const etag = response.headers.get('etag');
        if (!etag) throw new Error('Backblaze did not expose the uploaded part ETag. Enable ETag in the bucket CORS expose-headers setting.');
        completedParts[index] = { partNumber: part.partNumber, etag };
        completedBytes += end - start;
        onProgress(Math.min(100, Math.round((completedBytes / file.size) * 100)));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, upload.parts.length) }, () => worker()));
    const completeResponse = await fetch('/api/b2/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'complete', channelId, key: upload.key, uploadId: upload.uploadId, parts: completedParts }),
    });
    await responseJson(completeResponse);
    onProgress(100);
    return upload.key;
  } catch (error) {
    controller.abort();
    await fetch('/api/b2/upload', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channelId, key: upload.key, uploadId: upload.uploadId }),
    }).catch(() => undefined);
    throw error;
  }
}
