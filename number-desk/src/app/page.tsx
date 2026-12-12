"use client";

import { useCallback, useEffect, useState } from "react";
import { countSegments, partCost } from "../lib/segments";

type Session = {
  connected: boolean;
  simulated: boolean;
  viewerName: string;
  stage: "production" | "preview";
};

type DeskNumber = {
  e164: string;
  telnyxId: string;
  monthlyCost: string | null;
  messaging: "off" | "ready";
  messagingDetail: string;
};

type Inbound = {
  id: string;
  sender: string;
  body: string;
  receivedAt: string;
};

const KEY_NOTE =
  "Add your Telnyx API key as TELNYX_API_KEY in the app secret store. This page never asks you to paste it here.";

export default function Page() {
  const [session, setSession] = useState<Session | null>(null);
  const [loadError, setLoadError] = useState("");
  const [numbers, setNumbers] = useState<DeskNumber[]>([]);
  const [numbersError, setNumbersError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [inbox, setInbox] = useState<Inbound[]>([]);
  const [inboxError, setInboxError] = useState("");
  const [to, setTo] = useState("");
  const [text, setText] = useState("");
  const [buying, setBuying] = useState(false);
  const [sending, setSending] = useState(false);
  const [buyError, setBuyError] = useState("");
  const [sendError, setSendError] = useState("");
  const [sendNote, setSendNote] = useState("");

  const connected = session?.connected === true;
  const preview = session?.stage === "preview";
  const selected = numbers.find((number) => number.telnyxId === selectedId) ?? null;
  const segments = countSegments(text);

  const loadNumbers = useCallback(async () => {
    const response = await fetch("/api/numbers", { cache: "no-store" });
    const body = await readJson(response);
    if (!response.ok) {
      setNumbersError(messageOf(body, "The number list could not be loaded."));
      setNumbers([]);
      return;
    }
    if (body.connected !== true) {
      setNumbers([]);
      setNumbersError("");
      return;
    }
    const rows = Array.isArray(body.numbers) ? (body.numbers as DeskNumber[]) : [];
    setNumbers(rows);
    setNumbersError("");
    setSelectedId((current) => current || rows[0]?.telnyxId || "");
  }, []);

  useEffect(() => {
    let cancel = false;
    fetch("/api/session", { cache: "no-store" })
      .then(async (response) => {
        const body = await readJson(response);
        if (!response.ok) throw new Error(messageOf(body, "The desk could not tell who is signed in."));
        if (!cancel) setSession(body as Session);
      })
      .catch((error: unknown) => {
        if (!cancel) setLoadError(error instanceof Error ? error.message : "The desk could not load.");
      });
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    if (!connected) return;
    void loadNumbers().catch((error: unknown) => {
      setNumbersError(error instanceof Error ? error.message : "The number list could not be loaded.");
    });
  }, [connected, loadNumbers]);

  const loadInbox = useCallback(async (telnyxId: string) => {
    const response = await fetch(`/api/numbers/${encodeURIComponent(telnyxId)}/messages`, { cache: "no-store" });
    const body = await readJson(response);
    const rows = Array.isArray(body.messages) ? (body.messages as Inbound[]) : [];
    setInbox(rows);
    if (!response.ok || typeof body.error === "string") {
      setInboxError(messageOf(body, "Inbound messages could not be loaded."));
      return;
    }
    setInboxError("");
  }, []);

  useEffect(() => {
    if (!connected || !selectedId) {
      setInbox([]);
      return;
    }
    void loadInbox(selectedId).catch((error: unknown) => {
      setInboxError(error instanceof Error ? error.message : "Inbound messages could not be loaded.");
    });
  }, [connected, selectedId, loadInbox]);

  async function buy() {
    setBuying(true);
    setBuyError("");
    try {
      const response = await fetch("/api/numbers", { method: "POST" });
      const body = await readJson(response);
      if (!response.ok) {
        setBuyError(messageOf(body, "Telnyx did not sell a number."));
        return;
      }
      await loadNumbers();
      const bought = body.number as DeskNumber | undefined;
      if (bought?.telnyxId) setSelectedId(bought.telnyxId);
    } catch (error: unknown) {
      setBuyError(error instanceof Error ? error.message : "Telnyx did not sell a number.");
    } finally {
      setBuying(false);
    }
  }

  async function send() {
    if (!selected) return;
    setSending(true);
    setSendError("");
    setSendNote("");
    try {
      const response = await fetch("/api/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: selected.e164, to, text }),
      });
      const body = await readJson(response);
      if (!response.ok) {
        setSendError(messageOf(body, "Telnyx did not send that message."));
        return;
      }
      const count = typeof body.segments === "number" ? body.segments : segments.segments;
      setSendNote(`Sent ${count} part${count === 1 ? "" : "s"} at $0.004 each.`);
      setText("");
    } catch (error: unknown) {
      setSendError(error instanceof Error ? error.message : "Telnyx did not send that message.");
    } finally {
      setSending(false);
    }
  }

  const buyDisabled = !connected || preview || buying;
  const sendDisabled = !connected || preview || sending || !selected || selected.messaging !== "ready" || text.trim() === "";

  return (
    <main className="desk">
      <header>
        <h1>Number desk</h1>
        <p>US local SMS on your own Telnyx account. Sole proprietor, no EIN. $1.10 a month, $0.004 per part.</p>
      </header>
      {session?.simulated ? (
        <p className="banner">This local viewer is simulated. Nothing here is a signed-in Telnyx account.</p>
      ) : null}
      {loadError ? <p className="error">{loadError}</p> : null}
      <div className="grid">
        <div className="stack">
          <section className="buy">
            <h2>Buy a number</h2>
            <button className="primary" type="button" disabled={buyDisabled} onClick={() => void buy()}>
              {buying ? "Buying the $1.10 number…" : "Get a number · $1.10/mo"}
            </button>
            {!connected ? (
              <p className="note">Get a number stays off until your Telnyx key is connected. {KEY_NOTE}</p>
            ) : (
              <p className="note">
                One click searches your Telnyx account and buys the cheapest US local number that can send and receive SMS.
                Messaging stays off until 10DLC is approved.
              </p>
            )}
            {preview ? <p className="note">This preview cannot charge your Telnyx account.</p> : null}
            {buyError ? <p className="error">{buyError}</p> : null}
          </section>
          <section>
            <h2>Your numbers</h2>
            {connected ? (
              <button className="secondary" type="button" onClick={() => void loadNumbers()}>
                Refresh list
              </button>
            ) : null}
            {!connected ? (
              <p className="note">The list stays empty until your Telnyx key is connected. Then it shows each number, messaging status, and monthly cost.</p>
            ) : null}
            {numbersError ? <p className="error">{numbersError}</p> : null}
            {connected && numbers.length === 0 && !numbersError ? <p className="note">No numbers on this Telnyx account yet.</p> : null}
            <ul className="number-list">
              {numbers.map((number) => (
                <li key={number.telnyxId || number.e164}>
                  <button type="button" aria-pressed={number.telnyxId === selectedId} onClick={() => setSelectedId(number.telnyxId)}>
                    <span className="e164">{number.e164}</span>
                    <span className={number.messaging === "ready" ? "meta ready" : "meta off"}>
                      {number.messaging === "ready" ? "Messaging ready" : "Messaging off"}
                    </span>
                    <span className="meta">{number.monthlyCost ? `$${number.monthlyCost}/mo` : "Monthly cost not stored"}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <section className="detail">
          <h2>{selected ? selected.e164 : "Selected number"}</h2>
          {selected ? (
            <p className={selected.messaging === "ready" ? "ok" : "banner"}>{selected.messagingDetail}</p>
          ) : (
            <p className="note">
              {connected
                ? "Select a number to send and to read inbound texts."
                : "Send and receive stay off until your Telnyx key is connected."}
            </p>
          )}
          <label>
            To
            <input
              value={to}
              onChange={(event) => setTo(event.target.value)}
              inputMode="tel"
              placeholder="+12025550123"
              disabled={!connected || !selected}
              aria-label="Recipient number"
            />
          </label>
          <label>
            Message
            <textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              disabled={!connected || !selected}
              aria-label="Message body"
              maxLength={1000}
            />
          </label>
          <p className="note">
            {segments.segments === 0
              ? "A blank message is 0 parts. SMS is $0.004 per part, plus carrier fees."
              : `${segments.segments} ${segments.encoding} part${segments.segments === 1 ? "" : "s"} · $0.004 per part · about $${partCost(segments.segments)} before carrier fees.`}
          </p>
          <button className="primary" type="button" disabled={sendDisabled} onClick={() => void send()}>
            {sending ? "Sending…" : segments.segments > 0 ? `Send · ${segments.segments} part${segments.segments === 1 ? "" : "s"} · $0.004` : "Send"}
          </button>
          {!connected ? <p className="note">Send stays off until your Telnyx key is connected. After that it still waits for an approved sole-proprietor brand, an active campaign, and an assignment for this number.</p> : null}
          {sendError ? <p className="error">{sendError}</p> : null}
          {sendNote ? <p className="ok">{sendNote}</p> : null}
          <h2>Inbound</h2>
          {connected && selected ? (
            <button className="secondary" type="button" onClick={() => void loadInbox(selected.telnyxId)}>
              Refresh inbound
            </button>
          ) : null}
          {!connected ? (
            <p className="note">Inbound messages stay hidden until your Telnyx key is connected. After that, this list shows the sender, body, and time for the selected number.</p>
          ) : null}
          {inboxError ? <p className="error">{inboxError}</p> : null}
          {connected && selected && inbox.length === 0 && !inboxError ? (
            <p className="note">No inbound SMS in the last 30 days. Messaging has to be on before Telnyx can deliver texts to this number.</p>
          ) : null}
          <ul className="inbox">
            {inbox.map((message) => (
              <li key={message.id}>
                <span className="from">{message.sender}</span>
                {" · "}
                <time dateTime={message.receivedAt}>{formatWhen(message.receivedAt)}</time>
                <p>{message.body || "(no text)"}</p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const body = (await response.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function messageOf(body: Record<string, unknown>, fallback: string): string {
  return typeof body.error === "string" && body.error ? body.error : fallback;
}
