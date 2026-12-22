-- Broadcast send queue: each queued message can be picked up by one run only.
-- The send-queue workflow calls broadcast_claim_send() right before sending,
-- so overlapping runs (or a second n8n instance) cannot send the same row twice.
-- A claimed row whose run died stays 'queued' with claimed_at set and is not
-- resent automatically (at most once).

alter table public.broadcast_sends add column if not exists claimed_at timestamptz;

create or replace function public.broadcast_claim_send(p_send_id uuid)
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  with c as (
    update public.broadcast_sends
       set claimed_at = now()
     where id = p_send_id and status = 'queued' and claimed_at is null
    returning id
  )
  select jsonb_build_object('claimed', exists (select 1 from c));
$$;

revoke all on function public.broadcast_claim_send(uuid) from public, anon, authenticated;
grant execute on function public.broadcast_claim_send(uuid) to service_role;
