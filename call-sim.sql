-- CALL SIMULATOR — run once in the Supabase SQL editor (after recharge-sim.sql).
-- One row per practice call. The page saves the transcript when the trainee hangs up and the
-- marking when the call scorer (n8n "Healf Training - Call Scoring") returns it.

create table if not exists call_attempts (
  id               bigserial primary key,
  trainee_id       int not null references trainees(id),
  ticket_id        int not null references tickets(id),
  started_at       timestamptz,
  ended_at         timestamptz,
  duration_s       int,
  hold_seconds     int not null default 0,
  transcript       jsonb not null default '[]',   -- [{who: agent|customer|hold, text, at}]
  notes            text,                         -- notes taken during the call
  post_call_email  text,
  shopify_actions  text,                         -- what was done in the Shopify sim during/after the call
  recharge_actions text,
  score            int,
  call_feedback    text,
  actions_feedback text,
  marked_at        timestamptz,
  created_at       timestamptz not null default now()
);
create index if not exists call_attempts_trainee_idx on call_attempts (trainee_id, ticket_id);

-- Shopify / Recharge actions done during a call belong to that call, not to the ticket's
-- email submission, so they are stamped with the call instead.
alter table shop_actions     add column if not exists call_id bigint references call_attempts(id);
alter table recharge_actions add column if not exists call_id bigint references call_attempts(id);

alter table call_attempts enable row level security;
create policy "auth read call_attempts"   on call_attempts for select to authenticated using (true);
create policy "auth insert call_attempts" on call_attempts for insert to authenticated with check (true);
create policy "auth update call_attempts" on call_attempts for update to authenticated using (true);
