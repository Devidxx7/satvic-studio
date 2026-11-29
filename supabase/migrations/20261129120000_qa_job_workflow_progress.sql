alter table public.qa_jobs
  add column if not exists workflow_mode text check (workflow_mode in ('sarvam', 'review')),
  add column if not exists workflow_stage text,
  add column if not exists voice_review_completed boolean not null default false,
  add column if not exists transcript_review_completed boolean not null default false;

notify pgrst, 'reload schema';
