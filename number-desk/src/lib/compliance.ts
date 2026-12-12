const APPROVED_IDENTITY = new Set(["VERIFIED", "VETTED_VERIFIED"]);

export type BrandRecord = {
  brandId: string;
  entityType: string;
  identityStatus: string;
};

export type CampaignRecord = {
  campaignId: string;
  brandId: string;
  status: string;
};

export type AssignmentRecord = {
  phoneNumber: string;
  assignmentStatus: string;
  brandId: string;
  campaignId: string;
  failureReasons: string;
};

export type ComplianceSnapshot = {
  brands: BrandRecord[];
  campaigns: CampaignRecord[];
  assignments: AssignmentRecord[];
};

export type SendDecision = { ok: true } | { ok: false; reason: string };

export function evaluateSend(e164: string, snapshot: ComplianceSnapshot): SendDecision {
  const sole = snapshot.brands.filter((brand) => brand.entityType === "SOLE_PROPRIETOR");
  if (sole.length === 0) {
    return {
      ok: false,
      reason: "Sending is off until a sole-proprietor 10DLC brand is on this Telnyx account. The brand fee is $4 once.",
    };
  }
  const approved = sole.filter((brand) => APPROVED_IDENTITY.has(brand.identityStatus));
  if (approved.length === 0) {
    const status = sole.map((brand) => brand.identityStatus || "unknown").join(", ");
    return {
      ok: false,
      reason: `Sending is off until the sole-proprietor brand is verified. Current identity status: ${status}.`,
    };
  }
  const approvedBrandIds = new Set(approved.map((brand) => brand.brandId));
  const activeCampaigns = snapshot.campaigns.filter(
    (campaign) => approvedBrandIds.has(campaign.brandId) && campaign.status === "ACTIVE",
  );
  if (activeCampaigns.length === 0) {
    return {
      ok: false,
      reason: "Sending is off until a sole-proprietor campaign is ACTIVE. The campaign fee is $2 per month.",
    };
  }
  const activeCampaignIds = new Set(activeCampaigns.map((campaign) => campaign.campaignId));
  const assignment = snapshot.assignments.find((item) => phonesEqual(item.phoneNumber, e164));
  if (!assignment) {
    return {
      ok: false,
      reason: "Sending is off until this number is assigned to the approved sole-proprietor campaign.",
    };
  }
  if (assignment.assignmentStatus !== "ASSIGNED") {
    const failure = assignment.failureReasons ? ` ${assignment.failureReasons}` : "";
    return {
      ok: false,
      reason: `Sending is off while assignment status is ${assignment.assignmentStatus || "unknown"}.${failure}`,
    };
  }
  if (!activeCampaignIds.has(assignment.campaignId) && !approvedBrandIds.has(assignment.brandId)) {
    return {
      ok: false,
      reason: "Sending is off because this number is not assigned to the verified sole-proprietor campaign.",
    };
  }
  if (assignment.brandId && !approvedBrandIds.has(assignment.brandId)) {
    return {
      ok: false,
      reason: "Sending is off because this number is assigned to a brand that is not the verified sole proprietor.",
    };
  }
  if (assignment.campaignId && !activeCampaignIds.has(assignment.campaignId)) {
    return {
      ok: false,
      reason: "Sending is off because this number's campaign is not ACTIVE.",
    };
  }
  return { ok: true };
}

export function messagingLabel(decision: SendDecision): { messaging: "off" | "ready"; messagingDetail: string } {
  if (decision.ok) {
    return {
      messaging: "ready",
      messagingDetail: "Sole-proprietor brand and campaign are approved, and this number is assigned.",
    };
  }
  return { messaging: "off", messagingDetail: decision.reason };
}

export function phonesEqual(left: string, right: string): boolean {
  return normalizePhone(left) === normalizePhone(right);
}

export function normalizePhone(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("+")) return `+${trimmed.slice(1).replace(/\D/g, "")}`;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return trimmed;
}

export function parseBrands(body: unknown): BrandRecord[] {
  return rows(body).flatMap((row) => {
    const brandId = text(row, "brandId", "brand_id");
    const entityType = text(row, "entityType", "entity_type");
    const identityStatus = text(row, "identityStatus", "identity_status");
    if (!brandId || !entityType) return [];
    return [{ brandId, entityType, identityStatus: identityStatus ?? "" }];
  });
}

export function parseCampaigns(body: unknown): CampaignRecord[] {
  return rows(body).flatMap((row) => {
    const campaignId = text(row, "campaignId", "campaign_id");
    const brandId = text(row, "brandId", "brand_id");
    const status = text(row, "status", "campaignStatus", "campaign_status");
    if (!campaignId || !brandId) return [];
    return [{ campaignId, brandId, status: status ?? "" }];
  });
}

export function parseAssignments(body: unknown): AssignmentRecord[] {
  return rows(body).flatMap((row) => {
    const phoneNumber = text(row, "phoneNumber", "phone_number");
    if (!phoneNumber) return [];
    return [
      {
        phoneNumber,
        assignmentStatus: text(row, "assignmentStatus", "assignment_status") ?? "",
        brandId: text(row, "brandId", "brand_id", "tcrBrandId") ?? "",
        campaignId: text(row, "campaignId", "campaign_id", "telnyxCampaignId", "tcrCampaignId") ?? "",
        failureReasons: text(row, "failureReasons", "failure_reasons") ?? "",
      },
    ];
  });
}

function rows(body: unknown): Record<string, unknown>[] {
  if (!body || typeof body !== "object") return [];
  const record = body as Record<string, unknown>;
  const list = Array.isArray(record.records) ? record.records : Array.isArray(record.data) ? record.data : [];
  return list.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
}

function text(record: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return null;
}
