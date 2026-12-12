create table numbers (
  owner text not null,
  e164 text not null,
  telnyx_id text not null,
  monthly_cost text not null,
  created_at timestamptz not null default now(),
  primary key (owner, e164)
);

create table inbound_messages (
  owner text not null,
  message_id text not null,
  e164 text not null,
  sender text not null,
  body text not null,
  received_at timestamptz not null,
  primary key (owner, message_id)
);
