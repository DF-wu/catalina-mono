import { OUTLINE_PREVIEW_BATCH } from "@stanley2058/lilac-client-protocol";
import { railCurrentIndex, type RailItem } from "./timeline-outline";

export type PromptCursor = {
  position: number;
  direction: "earlier" | "newer";
  partialSizes?: ReadonlyMap<number, number>;
};

export function promptPage(items: readonly RailItem[], anchor?: number | PromptCursor) {
  const cursor = typeof anchor === "object" ? anchor : undefined;
  const position = typeof anchor === "number" ? anchor : cursor?.position;
  const index =
    position === undefined || (!cursor && items.length <= OUTLINE_PREVIEW_BATCH)
      ? items.length - 1
      : (railCurrentIndex(items, position) ?? -1);
  const size = cursor?.partialSizes?.get(cursor.position) ?? OUTLINE_PREVIEW_BATCH;
  const forward = cursor?.direction === "newer";
  const start = forward ? index : Math.max(0, index + 1 - size);
  const end = forward ? Math.min(items.length, index + size) : index + 1;
  const partialSizes = cursor?.partialSizes;
  const earlier: PromptCursor | undefined =
    start > 0
      ? { position: items[start - 1]!.position, direction: "earlier", partialSizes }
      : undefined;
  const newer: PromptCursor | undefined =
    end < items.length
      ? { position: items[end]!.position, direction: "newer", partialSizes }
      : undefined;
  return { page: items.slice(start, end).reverse(), earlier, newer };
}

export function beforeLoadedPrompts(
  position: number,
  page: readonly RailItem[],
  cursor?: PromptCursor,
): PromptCursor {
  // A partial page stops being the oldest after a fetch. Keep its length from either direction.
  const partialSizes = new Map(cursor?.partialSizes);
  if (page.length < OUTLINE_PREVIEW_BATCH) {
    partialSizes.set(page.at(-1)!.position, page.length);
    partialSizes.set(page[0]!.position, page.length);
  }
  return { position, direction: "earlier", partialSizes };
}
