alter table public.qa_jobs
  drop constraint if exists qa_jobs_folder_user_fkey,
  drop constraint if exists qa_jobs_folder_user_channel_fkey,
  drop constraint if exists qa_jobs_folder_id_fkey;

alter table public.qa_jobs
  add constraint qa_jobs_folder_id_fkey
  foreign key (folder_id) references public.qa_folders (id) on delete set null;

create index if not exists qa_jobs_folder_channel_created_idx
  on public.qa_jobs (folder_id, channel_id, created_at desc);
