alter table public.qa_folders
  drop column if exists feedback_form_url,
  drop column if exists feedback_sheet_url;

update auth.users
set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) - 'feedback_action_ids'
where raw_user_meta_data ? 'feedback_action_ids';
