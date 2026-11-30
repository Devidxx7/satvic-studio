type MediaDeliveryEvent = {
  storage: 'vercel_blob' | 'backblaze_b2';
  status: number;
  responseBytes: number;
  rangeRequested: boolean;
  timeToFirstByteMs: number;
};

export function logMediaDelivery(event: MediaDeliveryEvent) {
  const record = JSON.stringify({ event: 'media_delivery', feature: 'qa_video_playback', ...event });
  if (event.status >= 400) {
    console.warn(record);
    return;
  }
  console.info(record);
}
