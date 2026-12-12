export type TwilioCompliance = {
  approvedBrandSids: string[];
  verifiedCampaignCount: number;
  readyNumberSids: string[];
};

export type SendDecision = { ok: true } | { ok: false; reason: string };

export function evaluateSend(numberSid: string, snapshot: TwilioCompliance): SendDecision {
  if (snapshot.approvedBrandSids.length === 0) {
    return { ok: false, reason: "Sending is off until an A2P 10DLC brand on this Twilio account is APPROVED." };
  }
  if (snapshot.verifiedCampaignCount === 0) {
    return { ok: false, reason: "Sending is off until an A2P 10DLC campaign is VERIFIED." };
  }
  if (!snapshot.readyNumberSids.includes(numberSid)) {
    return {
      ok: false,
      reason: "Sending is off until this number is on the messaging service for that approved campaign.",
    };
  }
  return { ok: true };
}
