const assert = require("node:assert/strict");
const fs = require("node:fs");

// Use the external browser runtime, as with dictation-shortcut.browser.cjs.
const [playwrightPath, executablePath, fixtureUrl, out] = process.argv.slice(2);
if (!playwrightPath || !executablePath || !fixtureUrl || !out) {
  throw new Error(
    "Usage: node composer-ime.browser.cjs <playwright-core> <chromium> <fixture-url> <evidence-dir>",
  );
}
const url = new URL(fixtureUrl);
assert.equal(url.hostname, "127.0.0.1", "Use the local synthetic fixture only");
assert.ok(url.searchParams.get("thread"), "Use the empty-thread URL printed by dev:web");
const { chromium } = require(playwrightPath);
fs.mkdirSync(out, { recursive: true });

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.goto(url.origin + "/design-system#composer");
    let editor = page.locator('#composer [data-ui="composer-input"][contenteditable="true"]');
    await editor.waitFor();

    const reactDomUrl = await page.evaluate(
      () =>
        performance
          .getEntriesByType("resource")
          .find((entry) => new URL(entry.name).pathname.endsWith("/.vite/deps/react-dom.js"))?.name,
    );
    assert.ok(reactDomUrl, "Expected the fixture's loaded React DOM module");

    async function replaceDuringConfirmation(text, replacement) {
      await editor.evaluate(
        async (element, { text, replacement, reactDomUrl }) => {
          // The dev:web fixture uses Vite's optimized React DOM module.
          const { default: ReactDOM } = await import(reactDomUrl);
          const editor = element.editor;
          // Commit the initial controlled prop before replaying the confirmation batch.
          ReactDOM.flushSync(() => {
            editor.commands.setContent({
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text }] }],
            });
          });
          // Keep both transactions in ONE batch; flush React and its layout effects before asserting.
          // No send key or synthetic IME event is involved.
          ReactDOM.flushSync(() => {
            editor.view.dispatch(editor.state.tr.delete(1, editor.state.doc.content.size - 1));
            editor.view.dispatch(editor.state.tr.insertText(replacement, 1));
          });
        },
        { text, replacement, reactDomUrl },
      );
      assert.equal(
        await editor.innerText(),
        replacement,
        "IME confirmation must preserve the draft",
      );
    }

    await replaceDuringConfirmation("你", "你");
    console.log("PASS: confirming the same Zhuyin text preserves the draft");
    await replaceDuringConfirmation("保留前文，你好", "保留前文，你好");
    console.log("PASS: confirmation preserves a longer draft");
    await editor.evaluate(async (element, reactDomUrl) => {
      const { default: ReactDOM } = await import(reactDomUrl);
      const editor = element.editor;
      ReactDOM.flushSync(() => {
        editor.view.dispatch(editor.state.tr.delete(1, editor.state.doc.content.size - 1));
      });
    }, reactDomUrl);
    assert.equal(await editor.textContent(), "", "An intentional deletion must stay empty");
    console.log("PASS: an intentional deletion leaves the draft empty");
    await replaceDuringConfirmation("你", "你好");
    console.log("PASS: confirmation can change the composed text");
    await editor.press("Shift+Enter");
    await page.keyboard.insertText("下一行");
    assert.match(await editor.innerText(), /你好\n+下一行/);
    console.log("PASS: Shift+Enter still inserts a line break");
    await editor.screenshot({ path: out + "/composer-ime.png" });
    await editor.press("Enter");
    await page.waitForFunction(
      () => document.querySelector('#composer [data-ui="composer-input"]').textContent === "",
    );
    console.log("PASS: an ordinary Enter still submits the gallery draft");

    await page.goto(fixtureUrl);
    await page.getByLabel("Username", { exact: true }).fill("owner");
    await page.getByLabel("Password", { exact: true }).fill("native-fixture-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    // Visibility alone does not mean the IndexedDB draft has finished loading.
    editor = page.locator('#chat [data-ui="composer-input"][contenteditable="true"]');
    await editor.waitFor();
    await replaceDuringConfirmation("我還有點用嗎", "我還有點用嗎");
    console.log(
      "PASS: the real chat preserves the full phrase when confirmation returns the same text",
    );
    await replaceDuringConfirmation("確認前的草稿。", "注音確認後，草稿會保留。");
    // Observe the debounced IndexedDB write instead of assuming a delay or page-hide flush.
    await page.waitForFunction(
      (threadId) =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open("lilac-native-v1");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const read = db.transaction("drafts", "readonly").objectStore("drafts").getAll();
            read.onerror = () => {
              db.close();
              reject(read.error);
            };
            read.onsuccess = () => {
              db.close();
              resolve(
                read.result.some(
                  (row) =>
                    JSON.parse(row.key).at(-1) === threadId &&
                    row.text === "注音確認後，草稿會保留。",
                ),
              );
            };
          };
        }),
      url.searchParams.get("thread"),
    );
    await page.reload();
    await page.waitForFunction(
      () =>
        document.querySelector('#chat [data-ui="composer-input"]')?.textContent ===
        "注音確認後，草稿會保留。",
    );
    console.log("PASS: the real chat draft survives confirmation and reload");
    await page.screenshot({ path: out + "/chat-ime.png" });
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
