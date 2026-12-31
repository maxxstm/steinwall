-- SteinWall backend (Cloudflare D1): licenses, referrals, anonymous savings counter.
-- D1 has no public endpoint: only the Worker reaches it through its binding.

create table if not exists licenses (
  id text primary key,                       -- opaque license id (lid in the token)
  stripe_customer text,
  stripe_subscription text unique,
  checkout_session text unique,
  email text,
  plan text not null,                         -- monthly | yearly | founder
  status text not null default 'active',      -- active | past_due | canceled
  founder integer not null default 0,
  referral_code text unique not null,
  referred_by text,                           -- referral code used at purchase
  period_end text not null,                   -- ISO timestamp
  bonus_days integer not null default 0,      -- earned through referrals
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

create table if not exists referrals (
  id integer primary key autoincrement,
  referrer_code text not null references licenses (referral_code),
  referred_license text not null unique references licenses (id),
  credited_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Opt-in telemetry: one row per install and day, nothing else.
create table if not exists telemetry_daily (
  install_id text not null,
  day text not null,
  saved_usd real not null check (saved_usd >= 0 and saved_usd <= 1000),
  received_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key (install_id, day)
);

-- 2026-10-22: license mails and the cancel button.
alter table licenses add column key_emailed_at text;
alter table licenses add column last_resend_at text;
alter table licenses add column lang text;

-- Every cancellation received through the cancel button (§ 312k BGB), as proof of receipt.
create table if not exists cancellations (
  id integer primary key autoincrement,
  received_at text not null,
  email text not null,
  kind text not null,                         -- ordinary | extraordinary
  reason text,
  matched integer not null default 0          -- subscriptions ended at period end
);

-- Internal errors of the last 30 days, for the daily self-check (route and message only, no request data).
create table if not exists errors (
  id integer primary key autoincrement,
  at text not null,
  route text not null,
  message text not null
);

-- 2026-10-27: founder reservations, purchase and refund bookkeeping, contract proof, newsletter, site statistics.
create table if not exists founder_reservations (
  id text primary key, session_id text unique, state text not null default 'creating',
  expires_at integer not null, request_json text, created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create table if not exists savings_seed (id text primary key, usd real not null, provenance text not null, through_day text not null);
create table if not exists savings_consents (install_id text primary key, secret_hash text not null, version text not null, consented_at text not null, revoked_at text);
create table if not exists newsletter (
  email text primary key, state text not null default 'pending', version text not null,
  requested_at text not null, confirmed_at text, unsubscribed_at text,
  confirm_hash text, confirm_expires integer, unsubscribe_hash text, contact_synced integer not null default 0
);
create table if not exists newsletter_events (id integer primary key, day text not null, kind text not null);
create table if not exists newsletter_consents (id integer primary key, email text not null, action text not null, version text not null, at text not null);
create table if not exists analytics_daily (
  day text not null, event text not null, page text not null, source text not null, tool text not null, method text not null, n integer not null default 0,
  primary key (day, event, page, source, tool, method)
);
create table if not exists rate_limits (bucket text primary key, n integer not null, expires integer not null);
create table if not exists purchase_payments (invoice text primary key, customer text not null, subscription text, charge text, refunded integer not null default 0);
create table if not exists referral_rewards (
  customer text primary key, referred_license text unique not null, referrer_id text not null,
  invoice text unique not null, days integer not null default 14, revoked_at text
);
create table if not exists refunded_invoices (invoice text primary key, at text not null);
create table if not exists provider_events (id text primary key, at text not null);
create table if not exists contract_snapshots (license_id text primary key, version text not null, copy text not null);
create table if not exists withdrawals (
  id text primary key, name text not null, email text not null, contract text not null,
  received_at text not null, confirmation_emailed_at text, owner_emailed_at text
);
