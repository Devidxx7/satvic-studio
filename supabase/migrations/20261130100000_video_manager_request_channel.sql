alter table public.video_manager_requests
  add column if not exists channel_id text not null default 'satvic-movement';

update public.video_manager_requests
set channel_id = 'satvic-movement'
where channel_id is null;

alter table public.video_manager_requests
  drop constraint if exists video_manager_requests_channel_id_check;

alter table public.video_manager_requests
  add constraint video_manager_requests_channel_id_check
  check (channel_id in ('satvic-movement', 'satvic-yoga', 'satvic-youth', 'satvic-food'));

notify pgrst, 'reload schema';
