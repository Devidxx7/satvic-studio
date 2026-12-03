import { createClient } from '../../../lib/supabase/server';
import { channelIdFromUrl } from '../../../lib/products/channel-scope';

export const runtime = 'nodejs';
const folderFields = 'id, name, channel_id, created_at, video_type, is_shared, source_url, target_languages, video_manager_request_id';

export async function GET(request: Request) {
  try {
    const channelId = channelIdFromUrl(new URL(request.url));
    if (!channelId) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in to view your folders.' }, { status: 401 });
    const { data, error } = await supabase.from('qa_folders').select(`${folderFields}, user_id`).eq('channel_id', channelId).order('created_at', { ascending: true });
    if (error) throw error;
    const folders = (data || []).map(({ user_id, ...folder }) => ({ ...folder, is_owner: user_id === user.id }));
    return Response.json({ folders }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Could not load your folders.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const channelId = channelIdFromUrl(new URL(request.url));
    if (!channelId) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in before creating a folder.' }, { status: 401 });
    const body = await request.json().catch(() => null) as { name?: unknown; videoType?: unknown } | null;
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const videoType = body?.videoType;
    if (!name) return Response.json({ error: 'Enter a folder name.' }, { status: 400 });
    if (name.length > 80) return Response.json({ error: 'Folder names must be 80 characters or fewer.' }, { status: 400 });
    if (videoType !== 'short' && videoType !== 'long') return Response.json({ error: 'Choose Short-form or Long-form for this folder.' }, { status: 400 });
    const { data, error } = await supabase.from('qa_folders').insert({ user_id: user.id, channel_id: channelId, name, video_type: videoType }).select(folderFields).single();
    if (error?.code === '23505') return Response.json({ error: 'You already have a folder with that name.' }, { status: 409 });
    if (error || !data) throw error || new Error('Could not create this folder.');
    return Response.json({ folder: { ...data, is_owner: true } }, { status: 201, headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Could not create this folder.' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const channelId = channelIdFromUrl(new URL(request.url));
    if (!channelId) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in before updating a folder.' }, { status: 401 });
    const body = await request.json().catch(() => null) as { folderId?: unknown; name?: unknown; videoType?: unknown; isShared?: unknown } | null;
    const folderId = typeof body?.folderId === 'string' ? body.folderId : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(folderId)) {
      return Response.json({ error: 'Choose a valid project folder.' }, { status: 400 });
    }
    if (body?.isShared !== undefined) {
      if (typeof body.isShared !== 'boolean') return Response.json({ error: 'Choose whether to share this folder with everyone.' }, { status: 400 });
      const { data, error } = await supabase.from('qa_folders').update({ is_shared: body.isShared }).eq('id', folderId).eq('user_id', user.id).eq('channel_id', channelId)
        .select(folderFields).maybeSingle();
      if (error) throw error;
      if (!data) return Response.json({ error: 'This folder was not found in your account.' }, { status: 404 });
      return Response.json({ folder: { ...data, is_owner: true } }, { headers: { 'cache-control': 'no-store' } });
    }
    if (typeof body?.name === 'string') {
      const name = body.name.trim();
      if (!name) return Response.json({ error: 'Enter a folder name.' }, { status: 400 });
      if (name.length > 80) return Response.json({ error: 'Folder names must be 80 characters or fewer.' }, { status: 400 });
      const { data, error } = await supabase.from('qa_folders').update({ name }).eq('id', folderId).eq('user_id', user.id).eq('channel_id', channelId)
        .select(folderFields).maybeSingle();
      if (error?.code === '23505') return Response.json({ error: 'You already have a folder with that name.' }, { status: 409 });
      if (error) throw error;
      if (!data) return Response.json({ error: 'This folder was not found in your account.' }, { status: 404 });
      return Response.json({ folder: { ...data, is_owner: true } }, { headers: { 'cache-control': 'no-store' } });
    }
    if (body?.videoType !== undefined) {
      if (body.videoType !== 'short' && body.videoType !== 'long') return Response.json({ error: 'Choose Short-form or Long-form for this folder.' }, { status: 400 });
      const { data, error } = await supabase.from('qa_folders').update({ video_type: body.videoType }).eq('id', folderId).eq('user_id', user.id).eq('channel_id', channelId)
        .select(folderFields).maybeSingle();
      if (error) throw error;
      if (!data) return Response.json({ error: 'This folder was not found in your account.' }, { status: 404 });
      return Response.json({ folder: { ...data, is_owner: true } }, { headers: { 'cache-control': 'no-store' } });
    }
    return Response.json({ error: 'Choose a folder setting to update.' }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Could not update this folder.' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const channelId = channelIdFromUrl(new URL(request.url));
    if (!channelId) return Response.json({ error: 'Choose a valid channel.' }, { status: 400 });
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return Response.json({ error: 'Sign in before deleting a folder.' }, { status: 401 });
    const body = await request.json().catch(() => null) as { folderId?: unknown } | null;
    const folderId = typeof body?.folderId === 'string' ? body.folderId : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(folderId)) {
      return Response.json({ error: 'Choose a valid folder to delete.' }, { status: 400 });
    }

    const { data: folder, error: folderLookupError } = await supabase.from('qa_folders')
      .select('id').eq('id', folderId).eq('user_id', user.id).eq('channel_id', channelId).maybeSingle();
    if (folderLookupError) throw folderLookupError;
    if (!folder) return Response.json({ error: 'This folder was not found in your account.' }, { status: 404 });

    const { error: moveError } = await supabase.from('qa_jobs').update({ folder_id: null })
      .eq('user_id', user.id).eq('channel_id', channelId).eq('folder_id', folderId);
    if (moveError) throw moveError;

    const { error: deleteError } = await supabase.from('qa_folders').delete()
      .eq('id', folderId).eq('user_id', user.id).eq('channel_id', channelId);
    if (deleteError) throw deleteError;
    return Response.json({ deleted: true, videosMovedToProjects: true }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Could not delete this folder.' }, { status: 500 });
  }
}
