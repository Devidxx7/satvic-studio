alter table public.qa_jobs add column if not exists dubbed_audio_b2_key text;
alter table public.qa_jobs add column if not exists subtitle_b2_key text;
alter table public.qa_jobs add column if not exists dubbed_audio_error text;
alter table public.qa_jobs add column if not exists subtitle_error text;

create table if not exists public.youtube_publish_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  channel_id text not null check (channel_id in ('satvic-movement', 'satvic-yoga', 'satvic-youth', 'satvic-food')),
  folder_id uuid references public.qa_folders(id) on delete set null,
  status text not null default 'queued' check (status in ('queued', 'running', 'completed', 'partial', 'failed')),
  progress integer not null default 0 check (progress between 0 and 100),
  results jsonb not null default '[]'::jsonb,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.youtube_publish_runs enable row level security;
revoke all on public.youtube_publish_runs from anon, authenticated;
grant select, insert, update, delete on public.youtube_publish_runs to service_role;
create index if not exists youtube_publish_runs_user_created_idx
  on public.youtube_publish_runs (user_id, created_at desc);
