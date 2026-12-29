import { expect, test } from "bun:test";
import { OUTLINE_PREVIEW_BATCH } from "@stanley2058/lilac-client-protocol";
import { promptPage } from "../src/prompt-page";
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
  expect(promptPage(items, latest.earlier! + 1).page).toEqual(earlier.page);
});
