import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chooseCheapest, parseAvailable } from "./choose-number";
import { evaluateSend, type ComplianceSnapshot } from "./compliance";
import { countSegments } from "./segments";
import { deliverSms, purchaseCheapestNumber, type FetchLike } from "./telnyx";

describe("chooseCheapest", () => {
  it("picks the lowest US local SMS rental and adds the $0.10 SMS fee", () => {
    const chosen = chooseCheapest(
      parseAvailable({
        data: [
          number("+18885550100", "1.00", ["sms"]),
          number("+12025550199", "1.00", ["sms"]),
          number("+12125550100", "0.80", ["sms", "voice"]),
          number("+13125550100", "2.00", ["sms"]),
        ],
      }),
    );
    assert.equal(chosen.ok, true);
    if (!chosen.ok) return;
    assert.equal(chosen.number.phoneNumber, "+12125550100");
    assert.equal(chosen.number.monthlyCost, "0.90");
  });

  it("refuses a result above the $1.00 base rental", () => {
    const chosen = chooseCheapest([
      { phoneNumber: "+12125550100", monthlyCost: 1.5, upfrontCost: 0, features: ["sms"] },
    ]);
    assert.equal(chosen.ok, false);
  });
});

describe("10DLC send gate", () => {
  const ready: ComplianceSnapshot = {
    brands: [{ brandId: "brand-1", entityType: "SOLE_PROPRIETOR", identityStatus: "VERIFIED" }],
    campaigns: [{ campaignId: "camp-1", brandId: "brand-1", status: "ACTIVE" }],
    assignments: [
      {
        phoneNumber: "+12125550100",
        assignmentStatus: "ASSIGNED",
        brandId: "brand-1",
        campaignId: "camp-1",
        failureReasons: "",
      },
    ],
  };

  it("allows a verified sole proprietor with an assigned active campaign", () => {
    assert.equal(evaluateSend("+12125550100", ready).ok, true);
  });

  it("blocks an unverified sole proprietor and does not treat that as a send", () => {
    const decision = evaluateSend("+12125550100", {
      ...ready,
      brands: [{ brandId: "brand-1", entityType: "SOLE_PROPRIETOR", identityStatus: "SELF_DECLARED" }],
    });
    assert.equal(decision.ok, false);
  });

  it("blocks a number that is not assigned", () => {
    const decision = evaluateSend("+12125550100", { ...ready, assignments: [] });
    assert.equal(decision.ok, false);
  });
});

describe("segments", () => {
  it("counts a single GSM part and a multipart message", () => {
    assert.deepEqual(countSegments("a".repeat(160)), { segments: 1, encoding: "GSM-7" });
    assert.deepEqual(countSegments("a".repeat(161)), { segments: 2, encoding: "GSM-7" });
    assert.equal(countSegments("hi 😊").encoding, "UCS-2");
  });
});

describe("Telnyx calls", () => {
  it("buys one cheapest number and does not attach messaging", async () => {
    const { fetchImpl, calls } = scriptedFetch((url, init) => {
      if (url.includes("/available_phone_numbers")) {
        return {
          status: 200,
          body: {
            data: [number("+12125550111", "1.00", ["sms"]), number("+12125550100", "1.00", ["sms"])],
          },
        };
      }
      if (url.includes("/number_orders") && init?.method === "POST") {
        return { status: 200, body: { data: { id: "order-1", phone_numbers: [{ id: "num-1", phone_number: "+12125550100" }] } } };
      }
      return { status: 500, body: { errors: [{ title: "unexpected" }] } };
    });
    const bought = await purchaseCheapestNumber(fetchImpl, "test-key");
    assert.equal(bought.phoneNumber, "+12125550100");
    assert.equal(bought.telnyxId, "num-1");
    assert.equal(bought.monthlyCost, "1.10");
    const orders = calls.filter((call) => call.url.includes("/number_orders"));
    assert.equal(orders.length, 1);
    const payload = JSON.parse(String(orders[0].init?.body));
    assert.deepEqual(payload, { phone_numbers: [{ phone_number: "+12125550100" }] });
    assert.equal(Object.hasOwn(payload, "messaging_profile_id"), false);
  });

  it("does not call Telnyx when sending is blocked", async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      throw new Error("send should not reach Telnyx");
    };
    const result = await deliverSms(fetchImpl, "test-key", "+12125550100", "+13125550100", "hello", false);
    assert.equal(result.ok, false);
    assert.equal(calls, 0);
  });

  it("surfaces a Telnyx send error once and does not retry", async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return Response.json({ errors: [{ code: "40300", title: "Blocked", detail: "Unregistered 10DLC" }] }, { status: 409 });
    };
    const result = await deliverSms(fetchImpl, "test-key", "+12125550100", "+13125550100", "hello", true);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /Unregistered 10DLC/);
    assert.equal(calls, 1);
  });
});

function number(phone: string, monthly: string, features: string[]) {
  return {
    phone_number: phone,
    features: features.map((name) => ({ name })),
    cost_information: { monthly_cost: monthly, upfront_cost: "0.00", currency: "USD" },
  };
}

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
