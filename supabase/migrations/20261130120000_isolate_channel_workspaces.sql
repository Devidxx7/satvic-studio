alter table public.qa_folders
  add column if not exists channel_id text not null default 'satvic-movement'
  check (channel_id in ('satvic-movement', 'satvic-yoga', 'satvic-youth', 'satvic-food'));

alter table public.qa_jobs
  add column if not exists channel_id text not null default 'satvic-movement'
  check (channel_id in ('satvic-movement', 'satvic-yoga', 'satvic-youth', 'satvic-food'));

update public.qa_folders set channel_id = 'satvic-movement' where channel_id is null;
update public.qa_jobs set channel_id = 'satvic-movement' where channel_id is null;

drop index if exists public.qa_folders_user_name_idx;
create unique index if not exists qa_folders_user_channel_name_idx
  on public.qa_folders (user_id, channel_id, lower(name));
create unique index if not exists qa_folders_id_user_channel_idx
  on public.qa_folders (id, user_id, channel_id);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'qa_jobs_folder_user_channel_fkey') then
    alter table public.qa_jobs add constraint qa_jobs_folder_user_channel_fkey
      foreign key (folder_id, user_id, channel_id) references public.qa_folders (id, user_id, channel_id);
  end if;
end $$;

create index if not exists qa_jobs_user_channel_created_idx
  on public.qa_jobs (user_id, channel_id, created_at desc);

drop policy if exists "Users can read their own QA jobs" on public.qa_jobs;
drop policy if exists "Users can read own and shared QA jobs" on public.qa_jobs;
create policy "Users can read own and shared QA jobs" on public.qa_jobs for select to authenticated
  using (
    (select auth.uid()) = user_id
    or exists (
      select 1 from public.qa_folders
      where qa_folders.id = qa_jobs.folder_id
        and qa_folders.is_shared
        and qa_folders.channel_id = qa_jobs.channel_id
    )
  );

create or replace function public.start_video_manager_request(p_request_id uuid, p_manager_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  request_row public.video_manager_requests%rowtype;
  folder_row public.qa_folders%rowtype;
  base_name text;
  folder_name text;
  suffix text;
  suffix_number integer := 1;
begin
  if not exists (
    select 1 from public.profiles
    where user_id = p_manager_id and role = 'Video Dubbing Manager'
  ) then
    raise exception 'Only Video Dubbing Managers can start requests.' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_manager_id::text)::bigint);

  select * into request_row
  from public.video_manager_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Video request not found.' using errcode = 'P0002';
  end if;

  if request_row.status = 'in_progress' then
    select * into folder_row
    from public.qa_folders
    where video_manager_request_id = request_row.id;
    if found then
      if folder_row.user_id <> p_manager_id then
        raise exception 'This request is already assigned to another manager.' using errcode = '40001';
      end if;
      return to_jsonb(folder_row);
    end if;
  end if;

  if request_row.status <> 'pending' then
    raise exception 'Video request is no longer pending.' using errcode = '40001';
  end if;

  base_name := left(request_row.project_name, 80);
  folder_name := base_name;
  while exists (
    select 1 from public.qa_folders
    where user_id = p_manager_id
      and channel_id = request_row.channel_id
      and lower(name) = lower(folder_name)
  ) loop
    suffix_number := suffix_number + 1;
    suffix := format(' (%s)', suffix_number);
    folder_name := left(base_name, 80 - char_length(suffix)) || suffix;
  end loop;

  insert into public.qa_folders (
    user_id,
    channel_id,
    name,
    video_type,
    source_url,
    target_languages,
    video_manager_request_id
  ) values (
    p_manager_id,
    request_row.channel_id,
    folder_name,
    request_row.video_type,
    request_row.source_url,
    request_row.target_languages,
    request_row.id
  )
  returning * into folder_row;

  update public.video_manager_requests
  set status = 'in_progress'
  where id = request_row.id;

  return to_jsonb(folder_row);
end;
$$;

revoke all on function public.start_video_manager_request(uuid, uuid) from public, anon, authenticated;
grant execute on function public.start_video_manager_request(uuid, uuid) to service_role;
notify pgrst, 'reload schema';
