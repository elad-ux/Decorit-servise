-- Stub tables for testing the inventory migration on a local scratch database.
-- They mirror the shape of the production auth tables (columns used by the
-- gateway only). Never run this against production.
create extension if not exists pgcrypto;

create table if not exists public.authorized_users (
  id         uuid primary key default gen_random_uuid(),
  phone      text not null unique,
  name       text not null,
  role       text not null,
  active     boolean default true,
  created_at timestamptz default now(),
  last_seen  timestamptz
);

create table if not exists public.dashboard_sessions (
  id            uuid primary key default gen_random_uuid(),
  phone         text not null,
  role          text not null,
  name          text,
  session_token text not null unique,
  expires_at    timestamptz not null,
  created_at    timestamptz default now()
);

create table if not exists public.role_permissions (
  role        text not null,
  feature_key text not null,
  created_at  timestamptz not null default now(),
  primary key (role, feature_key)
);

create table if not exists public.broadcast_activity_log (
  id           uuid primary key default gen_random_uuid(),
  actor_phone  text not null,
  actor_name   text,
  actor_role   text,
  action       text not null,
  entity_type  text not null,
  entity_id    text,
  entity_label text,
  details      jsonb,
  created_at   timestamptz not null default now()
);
