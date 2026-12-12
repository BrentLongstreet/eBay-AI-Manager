import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadEnvConfig } from "@next/env";
import { chooseLocalNumber, parseAvailable } from "./choose-number";
import { evaluateSend } from "./compliance";
import { countSegments } from "./segments";
import { deliverSms, listOwnedNumbers, loadCompliance, purchaseCheapestNumber, type FetchLike, type TwilioAuth } from "./twilio";

const AUTH: TwilioAuth = { accountSid: `AC${"a".repeat(32)}`, authToken: "test-token" };
const PN = `PN${"b".repeat(32)}`;

describe("chooseLocalNumber", () => {
  it("picks a US local SMS number at the published $1.15 rental", () => {
    const chosen = chooseLocalNumber(
      parseAvailable({
        available_phone_numbers: [
          { phone_number: "+18005550100", capabilities: { sms: true }, address_requirements: "none" },
          { phone_number: "+12125550199", capabilities: { SMS: true }, address_requirements: "any" },
          { phone_number: "+12125550100", capabilities: { sms: true }, address_requirements: "none" },
        ],
      }),
    );
    assert.equal(chosen.ok, true);
    if (!chosen.ok) return;
    assert.equal(chosen.number.phoneNumber, "+12125550100");
    assert.equal(chosen.number.monthlyCost, "1.15");
  });
});

describe("A2P 10DLC send gate", () => {
  const ready = {
    approvedBrandSids: ["BNbrand"],
    verifiedCampaignCount: 1,
    readyNumberSids: [PN],
  };

  it("allows a number on an approved campaign", () => {
    assert.equal(evaluateSend(PN, ready).ok, true);
  });

  it("blocks a number that is not on the campaign", () => {
    assert.equal(evaluateSend(PN, { ...ready, readyNumberSids: [] }).ok, false);
  });

  it("blocks when no brand is approved", () => {
    assert.equal(evaluateSend(PN, { ...ready, approvedBrandSids: [] }).ok, false);
  });
});

describe("local .env", () => {
  it("loads the Twilio keys from .env and does not require them in the shell", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "number-desk-env-"));
    const accountSid = `AC${"a".repeat(32)}`;
    await writeFile(path.join(dir, ".env"), `TWILIO_ACCOUNT_SID=${accountSid}\nTWILIO_AUTH_TOKEN=desk-test-token\n`);
    const loaded = loadEnvConfig(dir, true, { info() {}, error() {} }, true);
    assert.equal(loaded.combinedEnv.TWILIO_ACCOUNT_SID, accountSid);
    assert.equal(loaded.combinedEnv.TWILIO_AUTH_TOKEN, "desk-test-token");
    assert.equal(
      loaded.loadedEnvFiles.some((file) => file.path === ".env" || file.path.endsWith(`${path.sep}.env`)),
      true,
    );
    if (process.env.TWILIO_ACCOUNT_SID === accountSid) delete process.env.TWILIO_ACCOUNT_SID;
    if (process.env.TWILIO_AUTH_TOKEN === "desk-test-token") delete process.env.TWILIO_AUTH_TOKEN;
  });
});

describe("segments", () => {
  it("counts a single GSM segment and a multipart message", () => {
    assert.deepEqual(countSegments("a".repeat(160)), { segments: 1, encoding: "GSM-7" });
    assert.deepEqual(countSegments("a".repeat(161)), { segments: 2, encoding: "GSM-7" });
  });
});

describe("Twilio calls", () => {
  it("buys one local number and does not turn messaging on", async () => {
    const { fetchImpl, calls } = scriptedFetch((url, init) => {
      if (url.includes("/AvailablePhoneNumbers/US/Local.json")) {
        return {
          status: 200,
          body: {
            available_phone_numbers: [
              { phone_number: "+12125550111", capabilities: { sms: true }, address_requirements: "none" },
              { phone_number: "+12125550100", capabilities: { sms: true }, address_requirements: "none" },
            ],
          },
        };
      }
      if (url.includes("/IncomingPhoneNumbers.json") && init?.method === "POST") {
        return { status: 201, body: { sid: PN, phone_number: "+12125550100" } };
      }
      return { status: 500, body: { message: "unexpected" } };
    });
    const bought = await purchaseCheapestNumber(fetchImpl, AUTH);
    assert.equal(bought.phoneNumber, "+12125550100");
    assert.equal(bought.sid, PN);
    assert.equal(bought.monthlyCost, "1.15");
    const orders = calls.filter((call) => call.url.includes("/IncomingPhoneNumbers.json") && call.init?.method === "POST");
    assert.equal(orders.length, 1);
    const payload = String(orders[0].init?.body);
    assert.match(payload, /PhoneNumber=%2B12125550100/);
    assert.equal(payload.includes("SmsUrl"), false);
    assert.equal(payload.includes(AUTH.authToken), false);
  });

  it("does not call Twilio when sending is blocked", async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      throw new Error("send should not reach Twilio");
    };
    const result = await deliverSms(fetchImpl, AUTH, "+12125550100", "+13125550100", "hello", {
      ok: false,
      reason: "Sending is off until an A2P 10DLC brand on this Twilio account is APPROVED.",
    });
    assert.equal(result.ok, false);
    assert.equal(calls, 0);
  });

  it("lists incoming numbers without calling a messaging service", async () => {
    const urls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      urls.push(url);
      if (url.includes("/IncomingPhoneNumbers.json")) {
        return Response.json({ incoming_phone_numbers: [{ sid: PN, phone_number: "+12125550100" }] });
      }
      throw new Error(`list should not call ${url}`);
    };
    const owned = await listOwnedNumbers(fetchImpl, AUTH);
    assert.deepEqual(owned, [{ e164: "+12125550100", sid: PN }]);
    assert.equal(urls.some((url) => url.includes("/v1/Services")), false);
  });

  it("does not request a messaging service id that is not on the account", async () => {
    const urls: string[] = [];
    const missing = "MGa3129bfff5861f413438";
    const fetchImpl: FetchLike = async (url) => {
      urls.push(url);
      if (url.includes("/BrandRegistrations")) return Response.json({ data: [] });
      if (url.includes("/v1/Services?")) return Response.json({ services: [{ sid: missing }] });
      return Response.json({ code: 20404, message: `The requested resource ${url} was not found` }, { status: 404 });
    };
    const compliance = await loadCompliance(fetchImpl, AUTH);
    assert.deepEqual(compliance.readyNumberSids, []);
    assert.equal(urls.some((url) => url.includes(missing)), false);
  });

  it("surfaces a Twilio send error once and does not retry", async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return Response.json({ code: 30034, message: "Unregistered 10DLC test-token" }, { status: 400 });
    };
    const result = await deliverSms(fetchImpl, AUTH, "+12125550100", "+13125550100", "hello", { ok: true });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /Unregistered 10DLC/);
    assert.equal(result.error.includes(AUTH.authToken), false);
    assert.equal(calls, 1);
  });
});

function scriptedFetch(
  handler: (url: string, init?: RequestInit) => { status: number; body: unknown },
): { fetchImpl: FetchLike; calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const result = handler(url, init);
    return Response.json(result.body, { status: result.status });
  };
  return { fetchImpl, calls };
}
