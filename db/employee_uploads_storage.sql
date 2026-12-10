-- Move new uploads into private Supabase Storage.
-- Existing rows keep their bytea payload and keep being served from the API.
-- Run once in the Supabase SQL editor. Safe to re-run.

alter table employee_uploads add column if not exists storage_path text;
alter table employee_uploads alter column data drop not null;

-- A row is either a legacy blob or an object in the private bucket.
alter table employee_uploads drop constraint if exists employee_uploads_payload_present;
alter table employee_uploads
  add constraint employee_uploads_payload_present
  check (data is not null or storage_path is not null);
