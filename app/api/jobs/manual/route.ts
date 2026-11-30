import { createClient } from '../../../../lib/supabase/server';
import { isChannelId } from '../../../../features/products/registry';
import { isChannelJobBlobUrl } from '../../../../lib/products/channel-scope';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in before starting an analysis.' }, { status: 401 });
    const body = await request.json();
    const projectName = String(body.projectName || 'Dub review').slice(0, 120);
    const originalName = String(body.originalName || 'source video').slice(0, 180);
    const sourceLanguage = String(body.sourceLanguage || '');
    const targetLanguage = String(body.targetLanguage || '');
    const originalBlobUrl = String(body.originalBlobUrl || '');
    const dubbedBlobUrl = String(body.dubbedBlobUrl || '');
    const channelId = body.channelId;
    const videoType = body.videoType;
    if (!/^https:\/\/.+\.blob\.vercel-storage\.com\//.test(originalBlobUrl) || !/^https:\/\/.+\.blob\.vercel-storage\.com\//.test(dubbedBlobUrl)) return Response.json({ error: 'Upload both media files to private Blob storage first.' }, { status: 400 });
    if (!isChannelId(channelId)) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    if (!isChannelJobBlobUrl(originalBlobUrl, user.id, channelId) || !isChannelJobBlobUrl(dubbedBlobUrl, user.id, channelId)) return Response.json({ error: 'Both media uploads must belong to this channel.' }, { status: 403 });
    if (videoType !== 'short' && videoType !== 'long') return Response.json({ error: 'Choose Short-form or Long-form for this job.' }, { status: 400 });
    const folderId = body.folderId == null ? null : String(body.folderId);
    if (folderId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(folderId)) return Response.json({ error: 'Choose a valid folder.' }, { status: 400 });
    if (folderId) {
      const { data: folder, error: folderError } = await supabase.from('qa_folders').select('id, video_type').eq('id', folderId).eq('user_id', user.id).eq('channel_id', channelId).maybeSingle();
      if (folderError) throw folderError;
      if (!folder) return Response.json({ error: 'That folder does not belong to your account.' }, { status: 404 });
      if (folder.video_type !== videoType) return Response.json({ error: 'Choose a folder that matches this video format.' }, { status: 400 });
    }
    const { data, error } = await supabase.from('qa_jobs').insert({ user_id: user.id, channel_id: channelId, folder_id: folderId, video_type: videoType, project_name: projectName, original_name: originalName, source_language: sourceLanguage, target_language: targetLanguage, original_blob_url: originalBlobUrl, dubbed_blob_url: dubbedBlobUrl, status: 'running', workflow_mode: 'review', workflow_stage: 'uploaded' }).select('id').single();
    if (error || !data) throw error || new Error('Could not create a saved QA project.');
    return Response.json({ jobId: data.id });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Could not create the QA project.' }, { status: 500 });
  }
}
