alter table public.qa_jobs alter column original_blob_url drop not null;
alter table public.qa_jobs add column if not exists original_b2_key text;
alter table public.qa_jobs add column if not exists dubbed_b2_key text;
alter table public.qa_jobs add column if not exists report_b2_key text;
