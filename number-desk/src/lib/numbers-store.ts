import { sql } from "./db";

export type StoredNumber = {
  e164: string;
  telnyx_id: string;
  monthly_cost: string;
};

export async function rememberNumber(owner: string, e164: string, telnyxId: string, monthlyCost: string): Promise<void> {
  await sql(
    `insert into numbers (owner, e164, telnyx_id, monthly_cost)
     values ($1, $2, $3, $4)
     on conflict (owner, e164) do update set telnyx_id = excluded.telnyx_id, monthly_cost = excluded.monthly_cost`,
    [owner, e164, telnyxId, monthlyCost],
  );
}

export async function storedNumbers(owner: string): Promise<StoredNumber[]> {
  return sql<StoredNumber>(
    "select e164, telnyx_id, monthly_cost from numbers where owner = $1",
    [owner],
  );
}

export type StoredInbound = {
  message_id: string;
  sender: string;
  body: string;
  received_at: string;
};

export async function rememberInbound(
  owner: string,
  e164: string,
  message: { id: string; sender: string; body: string; receivedAt: string },
): Promise<void> {
  await sql(
    `insert into inbound_messages (owner, message_id, e164, sender, body, received_at)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (owner, message_id) do update set
       sender = excluded.sender,
       received_at = excluded.received_at,
       body = case when excluded.body <> '' then excluded.body else inbound_messages.body end`,
    [owner, message.id, e164, message.sender, message.body, message.receivedAt],
  );
}

export async function storedInbound(owner: string, e164: string): Promise<StoredInbound[]> {
  return sql<StoredInbound>(
    `select message_id, sender, body, received_at
     from inbound_messages
     where owner = $1 and e164 = $2
     order by received_at desc
     limit 20`,
    [owner, e164],
  );
}
