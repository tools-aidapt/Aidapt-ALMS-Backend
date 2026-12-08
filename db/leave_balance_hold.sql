-- Days come off the balance when the request is submitted.
-- Approval confirms that deduction. Rejection, cancellation, or a closed
-- prescription puts the days back. Existing rows stay false, so a request
-- that is already waiting still deducts only when it is finally approved.

alter table leave_requests
  add column if not exists balance_held boolean not null default false;
