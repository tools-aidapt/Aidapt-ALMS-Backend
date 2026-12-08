-- Half day leave: one working date, first or second half of the shift.
-- Days becomes numeric so a half day deducts 0.5 from the balance.
-- Run in the Supabase SQL editor. Safe to re-run.

alter table leave_requests
  alter column days type numeric using days::numeric;

alter table leave_requests
  add column if not exists half_day_session text;

alter table leave_requests drop constraint if exists leave_requests_half_day_session_check;

alter table leave_requests
  add constraint leave_requests_half_day_session_check
  check (
    half_day_session is null
    or (half_day_session in ('First Half', 'Second Half') and from_date = to_date)
  );
