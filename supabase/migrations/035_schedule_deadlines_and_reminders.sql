-- Give schedule entries a real deadline and persist reminder idempotency.
-- Pre-existing schedule rows have no owner in the old schema; assign their user_id manually
-- after identifying the correct account. They remain inaccessible until then.
alter table public.schedule_events
  add column if not exists user_id uuid references auth.users(id) on delete cascade,
  add column if not exists event_date date;

update public.schedule_events
set event_date = current_date + (
  (
    case day
      when 'Mon' then 1
      when 'Tue' then 2
      when 'Wed' then 3
      when 'Thu' then 4
      when 'Fri' then 5
      when 'Sat' then 6
      when 'Sun' then 7
    end - extract(isodow from current_date)::integer + 7
  ) % 7
)
where event_date is null;

alter table public.schedule_events alter column event_date set not null;
create index if not exists schedule_events_user_date_idx
  on public.schedule_events (user_id, event_date);

alter table public.schedule_events enable row level security;
drop policy if exists "Public read (single-tenant)" on public.schedule_events;
drop policy if exists "Owner read" on public.schedule_events;
create policy "Owner read" on public.schedule_events
  for select to authenticated using (user_id::text = auth.uid()::text);

create table if not exists public.schedule_reminder_deliveries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.schedule_events(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  stage text not null check (stage in ('24h', '6h', '1h')),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (event_id, stage)
);

alter table public.schedule_reminder_deliveries enable row level security;
