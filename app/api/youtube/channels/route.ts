import { createClient } from '../../../../lib/supabase/server';
import { channelIdFromUrl } from '../../../../lib/products/channel-scope';
import { callYoutubeWorker } from '../../../../lib/youtube/worker';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    const channelId = channelIdFromUrl(new URL(request.url));
    if (!channelId) return Response.json({ error: 'Choose a valid Satvic channel.' }, { status: 400 });
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in to view YouTube channel connections.' }, { status: 401 });
    const result = await callYoutubeWorker('/channels');
    return Response.json(result, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not load YouTube channel connections.';
    console.error(`[api/youtube/channels] ${message}`);
    return Response.json({ error: message }, { status: 502 });
  }
}
