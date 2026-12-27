import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { threadActions } from "../src/components/ThreadActions";

const options = { title: "Trip", state: "idle" as const, onSettle() {}, onDiscard() {} };

test("touch rows only expose a titled dialog trigger, including drafts", () => {
  for (const onSettle of [options.onSettle, undefined]) {
    const { actions } = threadActions({ ...options, onSettle }, true);
    const html = renderToStaticMarkup(actions);
    expect(html).toContain('aria-label="Actions for Trip"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toMatch(/Settle|Discard draft/);
    expect(actions?.props.actions.map((item: { label: string }) => item.label)).toEqual(
      onSettle ? ["Settle", "Discard draft"] : ["Discard draft"],
    );
  }
});

test("touch protects running threads without blocking Unsettle or desktop controls", () => {
  for (const state of ["working", "waiting"] as const) {
    expect(threadActions({ ...options, state }, true).menu[0]?.disabled).toBe(true);
    expect(threadActions({ ...options, state, settled: true }, true).menu[0]?.disabled).toBe(false);
    expect(threadActions({ ...options, state }, false).menu[0]?.disabled).toBe(false);
  }
  for (const touch of [true, false]) {
    const { menu } = threadActions({ ...options, settleDisabled: true, settled: true }, touch);
    expect(menu[0]).toMatchObject({ label: "Unsettle", disabled: true });
  }
});
