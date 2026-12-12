const GSM_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ ÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà".split(
    "",
  ),
);
const GSM_EXT = new Set("^{}\\[~]|€".split(""));

export type SegmentCount = {
  segments: number;
  encoding: "GSM-7" | "UCS-2";
};

export function countSegments(text: string): SegmentCount {
  if (text.length === 0) return { segments: 0, encoding: "GSM-7" };
  let septets = 0;
  for (const char of text) {
    if (GSM_BASIC.has(char)) {
      septets += 1;
      continue;
    }
    if (GSM_EXT.has(char)) {
      septets += 2;
      continue;
    }
    return ucs2(text);
  }
  if (septets <= 160) return { segments: 1, encoding: "GSM-7" };
  return { segments: Math.ceil(septets / 153), encoding: "GSM-7" };
}

function ucs2(text: string): SegmentCount {
  const chars = Array.from(text).length;
  if (chars <= 70) return { segments: 1, encoding: "UCS-2" };
  return { segments: Math.ceil(chars / 67), encoding: "UCS-2" };
}

export const SMS_PART_USD = 0.0083;

export function partCost(segments: number): string {
  return (segments * SMS_PART_USD).toFixed(4);
}
