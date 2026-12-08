-- One birthday notice per calendar day (PKT). Safe to re-run.
-- The API also creates this table on the first send if it is missing.

create table if not exists birthday_notification_log (
  for_date     date primary key,
  employee_ids uuid[] not null,
  created_at   timestamptz not null default now()
);
