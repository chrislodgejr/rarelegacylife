-- Every quiz step, on every page that carries the quiz (Chris, 2026-11-30: "A lot of ad spend and still haven't dialed in these
-- leads", then "do it all"). Before this, only /protect's steps reached Endless One, and the quiz's first two answers were not counted
-- anywhere, so a visitor who left on question 1 or 2, or on /annuity-calculator at any step, left no trace. The quiz now logs each
-- step to retirement_landing_events as event 'quiz_step' with { page, step, from_ad, mobile } in metadata: a page name and a fixed
-- step key only, never anything typed. Re-runnable.
alter table public.retirement_landing_events drop constraint if exists retirement_landing_event_name;
alter table public.retirement_landing_events add constraint retirement_landing_event_name check (
  event_name in (
    'qr_landing_visit',
    'meeting_option_click',
    'form_start',
    'form_submission',
    'form_submission_success',
    'form_validation_error',
    'form_submission_error',
    'successful_appointment',
    'quiz_step'
  )
);
