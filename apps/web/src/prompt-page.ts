import { OUTLINE_PREVIEW_BATCH } from "@stanley2058/lilac-client-protocol";
import { railCurrentIndex, type RailItem } from "./timeline-outline";

export function promptPage(items: readonly RailItem[], anchor?: number) {
  const end =
    anchor === undefined || items.length <= OUTLINE_PREVIEW_BATCH
      ? items.length
      : (railCurrentIndex(items, anchor) ?? 0) + 1;
  const start = Math.max(0, end - OUTLINE_PREVIEW_BATCH);
  return {
    page: items.slice(start, end).reverse(),
    earlier: items[start - 1]?.position,
    newer:
      end < items.length
        ? items[Math.min(items.length, end + OUTLINE_PREVIEW_BATCH) - 1]?.position
        : undefined,
  };
}
