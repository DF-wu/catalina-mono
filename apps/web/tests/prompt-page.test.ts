import { expect, test } from "bun:test";
import { OUTLINE_PREVIEW_BATCH } from "@stanley2058/lilac-client-protocol";
import { beforeLoadedPrompts, promptPage } from "../src/prompt-page";
import { railItems } from "../src/timeline-outline";

test("keeps all short conversation prompts together, newest first", () => {
  expect(promptPage([]).page).toEqual([]);
  const items = railItems({ positions: [0, 4, 9] });
  expect(promptPage(items, 4)).toEqual({
    page: items.toReversed(),
    earlier: undefined,
    newer: undefined,
  });
  expect(promptPage(items.slice(0, 1)).page).toEqual([items[0]!]);
  const full = railItems({ positions: Array.from({ length: OUTLINE_PREVIEW_BATCH }, (_, i) => i) });
  expect(promptPage(full, 0).page).toEqual(full.toReversed());
});

test("pages by turn position across gaps and prepended history within the preview budget", () => {
  const positions = Array.from({ length: OUTLINE_PREVIEW_BATCH * 3 }, (_, index) => index * 2);
  const items = railItems({ positions });
  const latest = promptPage(items.slice(OUTLINE_PREVIEW_BATCH));
  expect(latest.page).toEqual(items.slice(-OUTLINE_PREVIEW_BATCH).reverse());
  const earlier = promptPage(items, latest.earlier);
  expect(earlier.page).toEqual(
    items.slice(OUTLINE_PREVIEW_BATCH, -OUTLINE_PREVIEW_BATCH).reverse(),
  );
  expect(promptPage(items, earlier.newer).page).toEqual(latest.page);
  expect(promptPage(items, latest.earlier!.position + 1).page).toEqual(earlier.page);
});

test("Newer stops at the last prompt and Earlier retraces the anchored pages", () => {
  const items = railItems({ positions: Array.from({ length: 18 }, (_, index) => index) });
  const first = promptPage(items, 0);
  const middle = promptPage(items, first.newer);
  const last = promptPage(items, middle.newer);
  expect(first.page).toEqual(items.slice(0, 1));
  expect(middle.page).toEqual(items.slice(1, 17).reverse());
  expect(last.page).toEqual(items.slice(17));
  expect(last.newer).toBeUndefined();
  const back = promptPage(items, last.earlier);
  expect(back.page).toEqual(middle.page);
  expect(promptPage(items, back.earlier).page).toEqual(first.page);
});

test("sparse pages stay disjoint and reversible on both sides of a reading position", () => {
  const positions = Array.from({ length: 38 }, (_, index) => index * 3);
  const items = railItems({ positions });
  for (const position of positions) {
    const opening = promptPage(items, position + 1);
    const pages = [opening.page];
    let current = opening;
    while (current.newer !== undefined) {
      const next = promptPage(items, current.newer);
      expect(promptPage(items, next.earlier).page).toEqual(current.page);
      pages.unshift(next.page);
      current = next;
    }
    current = opening;
    while (current.earlier !== undefined) {
      const previous = promptPage(items, current.earlier);
      expect(promptPage(items, previous.newer).page).toEqual(current.page);
      pages.push(previous.page);
      current = previous;
    }
    expect(pages.flat()).toEqual(items.toReversed());
  }
});

test("prepending earlier history preserves a partial page in both directions", () => {
  const items = railItems({ positions: Array.from({ length: 39 }, (_, index) => index * 3) });
  const opening = promptPage(items.slice(19), items[36]!.position);
  const short = promptPage(items.slice(19), opening.earlier);
  expect(short.page).toEqual(items.slice(19, 21).reverse());
  const loaded = promptPage(
    items,
    beforeLoadedPrompts(items[18]!.position, short.page, opening.earlier),
  );
  expect(loaded.page).toEqual(items.slice(3, 19).reverse());
  const back = promptPage(items, loaded.newer);
  expect(back.page).toEqual(short.page);
  const initial = promptPage(items, back.newer);
  expect(initial.page).toEqual(opening.page);
  expect(promptPage(items, initial.earlier).page).toEqual(short.page);
});
