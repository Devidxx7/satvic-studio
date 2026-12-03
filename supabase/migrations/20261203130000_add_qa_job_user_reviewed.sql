alter table public.qa_jobs
  add column if not exists user_reviewed boolean not null default false;
