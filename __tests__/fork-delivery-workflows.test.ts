import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

type Step = {
  id?: string;
  if?: string;
  name: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
};
type Job = {
  concurrency?: { group: string; "cancel-in-progress": boolean };
  needs?: string[];
  if?: string;
  uses?: string;
  permissions?: Record<string, string>;
  with?: Record<string, string>;
  steps?: Step[];
};
type Workflow = { on: Record<string, unknown>; jobs: Record<string, Job> };
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function workflow(name: string): Promise<Workflow> {
  return Bun.YAML.parse(await Bun.file(`.github/workflows/${name}`).text()) as Workflow;
}

async function imageStep(name: string): Promise<string> {
  const image = await workflow("build-image.yml");
  const step = Object.values(image.jobs)
    .flatMap((job) => job.steps ?? [])
    .find((item) => item.name === name);
  expect(step?.run).toBeDefined();
  return step!.run!;
}

async function runGate(
  overrides: Record<string, string> = {},
): Promise<{ exitCode: number; argumentsText: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "lilac-publication-gate-"));
  temporaryRoots.push(root);
  const argumentsFile = path.join(root, "arguments");
  await writeFile(
    path.join(root, "git"),
    '#!/bin/sh\ncase "$1" in\nrev-parse) printf "%s\\n" "$CHECKOUT_SHA" ;;\nls-remote) printf "%s\\trefs/heads/main\\n" "$MAIN_SHA" ;;\nesac\n',
    { mode: 0o755 },
  );
  await writeFile(
    path.join(root, "gh"),
    '#!/bin/sh\nprintf "%s\\n" "$*" > "$GATE_ARGUMENTS"\nprintf "%s\\n" "$GATE_COUNT"\n',
    { mode: 0o755 },
  );
  const child = Bun.spawn(
    [
      "bash",
      "-eu",
      "-o",
      "pipefail",
      "-c",
      await imageStep("Require verification for the exact published commit"),
    ],
    {
      env: {
        ...process.env,
        PATH: `${root}:${process.env.PATH}`,
        PUBLISH_SHA: "candidate-sha",
        CHECKOUT_SHA: "candidate-sha",
        MAIN_SHA: "candidate-sha",
        VERIFIED_SHA: "",
        GITHUB_REPOSITORY: "owner/repo",
        GATE_COUNT: "1",
        GATE_ARGUMENTS: argumentsFile,
        ...overrides,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return {
    exitCode: await child.exited,
    argumentsText: (await Bun.file(argumentsFile).exists())
      ? await Bun.file(argumentsFile).text()
      : "",
  };
}

test("image publication requires successful push CI for the exact direct/manual SHA", async () => {
  const passed = await runGate();
  expect(passed.exitCode).toBe(0);
  expect(passed.argumentsText).toContain("head_sha=candidate-sha");
  expect(passed.argumentsText).toContain("event=push");
  expect(passed.argumentsText).toContain("status=success");
  expect((await runGate({ GATE_COUNT: "0" })).exitCode).toBe(1);
});

test("image publication rejects a different checkout and stale main", async () => {
  expect((await runGate({ CHECKOUT_SHA: "wrong-sha" })).exitCode).toBe(1);
  expect((await runGate({ MAIN_SHA: "newer-sha" })).exitCode).toBe(1);
});

test("sync publication accepts only its exact verified candidate", async () => {
  const passed = await runGate({ VERIFIED_SHA: "candidate-sha", GATE_COUNT: "0" });
  expect(passed.exitCode).toBe(0);
  expect(passed.argumentsText).toBe("");
  expect((await runGate({ VERIFIED_SHA: "different-sha" })).exitCode).toBe(1);
});

test("sync publication depends on successful verification and fast-forward of its pinned candidate", async () => {
  const sync = await workflow("sync-upstream.yml");
  expect(sync.jobs.images?.needs).toEqual(["prepare", "verify", "publish"]);
  expect(sync.jobs.images?.uses).toBe("./.github/workflows/build-image.yml");
  expect(sync.jobs.images?.with?.verified_sha).toBe("${{ needs.prepare.outputs.candidate_sha }}");
  expect(sync.jobs.images?.permissions?.actions).toBe("read");
  expect(sync.jobs.verify?.with?.ref).toBe("${{ needs.prepare.outputs.candidate_sha }}");
  const publish =
    sync.jobs.publish?.steps?.find(
      (step) => step.name === "Fast-forward main to the verified candidate",
    )?.run ?? "";
  expect(publish).not.toContain("gh workflow run");
  expect(publish).toContain('test "$(git rev-parse origin/main)" = "$BASELINE_SHA"');
  expect(sync.jobs.images?.if).toContain("needs.verify.result == 'success'");
  expect(sync.jobs.images?.if).toContain("needs.publish.result == 'success'");
});

test("image workflow binds checkout, tags and build metadata to the publication SHA", async () => {
  const image = await workflow("build-image.yml");
  expect(image.on.workflow_call).toBeDefined();
  expect(image.on.workflow_run).toBeDefined();
  expect(image.on.push).toBeUndefined();
  const source = await Bun.file(".github/workflows/build-image.yml").text();
  expect(source).toContain("github.event.workflow_run.head_sha");
  expect(source).toContain("LILAC_BUILD_COMMIT=${{ env.PUBLISH_SHA }}");
  expect(source).toContain("value=${{ matrix.variant.tag }}-${{ steps.source.outputs.short_sha }}");
  expect(source).not.toContain("type=sha,");
});

test("image publishers serialize each variant across direct, manual and reusable invocations", async () => {
  const image = await workflow("build-image.yml");
  expect(image.jobs["build-and-push"]?.concurrency).toEqual({
    group: "fork-core-image-${{ github.repository }}-${{ matrix.variant.tag }}",
    "cancel-in-progress": false,
  });
});

test("all CI jobs check out the requested candidate and footprint is strict", async () => {
  const ci = await workflow("ci.yml");
  for (const [name, job] of Object.entries(ci.jobs)) {
    const checkout = job.steps?.find((step) => step.uses?.startsWith("actions/checkout@"));
    // The source-checks aggregator only inspects job results and has no source checkout.
    if (!checkout) {
      expect(name).toBe("source-checks");
      continue;
    }
    expect(checkout.with?.ref).toBe("${{ inputs.ref || github.sha }}");
  }
  const footprint = ci.jobs["fork-footprint"]?.steps?.find(
    (step) => step.name === "Check modified upstream files against the allowlist",
  );
  expect(footprint?.run).toContain("--strict");
  expect(ci.jobs["computer-use"]).toBeDefined();
});

const target = "a".repeat(40);
const latest = "b".repeat(40);
const reviewer = "c".repeat(40);
const marker = `<!-- sync-upstream:v1 ${target} -->`;

function openReview(body = marker) {
  return JSON.stringify([{ number: 42, body, headRefOid: reviewer, isCrossRepository: false }]);
}

async function syncFixture() {
  const sync = await workflow("sync-upstream.yml");
  const root = await mkdtemp(path.join(tmpdir(), "lilac-sync-"));
  temporaryRoots.push(root);
  await writeFile(
    path.join(root, "git"),
    `#!/bin/sh
echo "git $*" >> calls
case "$*" in
  "rev-parse origin/main") echo "$BASELINE_SHA" ;;
  "rev-parse upstream/main") echo "$LATEST" ;;
  "rev-parse origin/$SYNC_BRANCH") echo "$REVIEW_SHA" ;;
  "rev-parse FETCH_HEAD") echo "$UPSTREAM_SHA" ;;
  "rev-parse HEAD") echo "$HEAD_SHA" ;;
  "merge-base --is-ancestor $LATEST $BASELINE_SHA") test "$INCLUDED" = yes ;;
  "merge-base --is-ancestor $TARGET $REVIEW_SHA"|"merge-base --is-ancestor $TARGET $LATEST") exit 0 ;;
  "merge-base --is-ancestor "*" HEAD") exit 0 ;;
  "merge-base "*|"show-ref "*) exit 1 ;;
  "rev-list --count $TARGET..$LATEST") echo 2 ;;
  "merge --no-ff "*) test "$CLEAN" = yes ;;
  "ls-files --unmerged") echo unresolved ;;
esac
`,
    { mode: 0o755 },
  );
  await writeFile(
    path.join(root, "gh"),
    `#!/bin/bash
echo "gh $*" >> calls
case "$*" in
  "pr list "*) jq -c "\${!#}" <<< "$PRS" ;;
  "pr create "*) echo https://example.invalid/pull/42 ;;
  "api --method POST repos/owner/repo/git/refs "*) exit 0 ;;
  "api --paginate repos/owner/repo/issues/42/comments"*) jq -c '.[0:1], .[1:]' comments ;;
  "api --method POST repos/owner/repo/issues/42/comments "*)
    jq --rawfile body "\${6#body=@}" '. + [{id: 91, user: {id: 41898282}, body: $body}]' comments > updated && mv updated comments ;;
  "api --method PATCH repos/owner/repo/issues/comments/"*)
    jq --rawfile body "\${6#body=@}" --argjson id "\${4##*/}" '(.[] | select(.id == $id)).body = $body' comments > updated && mv updated comments ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  const read = async (name: string) => {
    const file = Bun.file(path.join(root, name));
    return (await file.exists()) ? file.text() : "";
  };
  const steps = [...sync.jobs.prepare!.steps!, ...sync.jobs.publish!.steps!];
  async function run(id: string, overrides: Record<string, string> = {}, exitCode = 0) {
    const step = steps.find((item) => item.id === id || item.name === id);
    expect(step?.run).toBeDefined();
    await writeFile(path.join(root, "output"), "");
    const result = Bun.spawnSync(["bash", "-eu", "-o", "pipefail", "-c", step!.run!], {
      cwd: root,
      env: {
        PATH: `${root}:${process.env.PATH}`,
        GITHUB_OUTPUT: "output",
        GITHUB_STEP_SUMMARY: "summary",
        RUNNER_TEMP: root,
        GITHUB_RUN_ID: "1",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SERVER_URL: "https://example.invalid",
        GITHUB_REPOSITORY: "owner/repo",
        GH_REPO: "owner/repo",
        REF_TOKEN: "",
        SYNC_BRANCH: "automation/sync-upstream",
        EVENT_NAME: "schedule",
        PRS: "[]",
        TARGET: target,
        LATEST: latest,
        REVIEW_SHA: reviewer,
        UPSTREAM_SHA: target,
        BASELINE_SHA: "current",
        HEAD_SHA: "current",
        PR_NUMBER: "42",
        ...overrides,
      },
    });
    expect(result.exitCode).toBe(exitCode);
    return Object.fromEntries(
      (await read("output"))
        .trim()
        .split("\n")
        .map((line) => line.split("=")),
    );
  }
  return { run, read, steps, root };
}

test("first conflict opens one pinned review and later schedules only report distance", async () => {
  const { run, read, steps } = await syncFixture();
  const first = await run("merge", { LATEST: target });
  expect(first.mode).toBe("conflict");
  expect(first.candidate_sha).toBeUndefined();
  expect(first.existing_pr).toBeUndefined();
  expect(steps.find((step) => step.id === "create")?.if).toContain("existing_pr == ''");
  expect((await run("create", { UPSTREAM_SHA: first.upstream_sha! })).number).toBe("42");
  const body = await read("upstream-sync-pr.md");
  expect(body).toContain(marker);
  const initial = await read("calls");
  expect(initial).toContain(`-f sha=${target}`);
  expect(initial.match(/gh pr create/g)).toHaveLength(1);
  expect(initial).not.toContain("git push");
  const next = await run("merge", { PRS: openReview(body) });
  expect(next.mode).toBe("waiting");
  expect(await read("summary")).toContain("2 newer commits");
  expect((await read("calls")).slice(initial.length)).not.toMatch(
    /git (merge |switch|push)|gh (api|pr create|pr comment)/,
  );
  expect(steps.find((step) => step.id === "claude")?.if).toBe(
    "steps.merge.outputs.mode == 'conflict'",
  );
});

test("manual analysis uses the snapshot and current main even on a clean trial with reviewer commits", async () => {
  const { run, read } = await syncFixture();
  const result = await run("merge", {
    PRS: openReview(),
    EVENT_NAME: "workflow_dispatch",
    CLEAN: "yes",
    INCLUDED: "yes",
  });
  expect(result).toEqual({
    mode: "conflict",
    existing_pr: "42",
    upstream_sha: target,
    baseline_sha: "current",
    review_sha: reviewer,
  });
  const calls = await read("calls");
  expect(calls).toContain(`git merge --no-ff --no-commit ${target}`);
  expect(calls).not.toMatch(/git (push|switch)|gh (api|pr create|pr comment)/);
});

test("legacy prose, duplicate markers and unrelated targets cannot select a review snapshot", async () => {
  for (const body of [
    `Upstream target: ${target}`,
    `${marker}\n${marker}`,
    marker.replace(target, "d".repeat(40)),
  ]) {
    const { run, read } = await syncFixture();
    const result = await run("merge", {
      PRS: openReview(body),
      EVENT_NAME: "workflow_dispatch",
      INCLUDED: "yes",
    });
    expect(result.mode).toBe("waiting");
    expect(await read("summary")).toContain("Inspect the review head");
    expect(await read("calls")).not.toMatch(
      /git (merge |push|switch)|gh (api|pr create|pr comment)/,
    );
  }
});

const analysisMarker = "<!-- sync-upstream:analysis:v1 -->";
const actionsBot = { id: 41898282 };

async function analysisFixture(comments: { id: number; user: { id: number }; body: string }[]) {
  const { run, read, root } = await syncFixture();
  const before = await run("pr");
  await writeFile(path.join(root, "comments"), JSON.stringify(comments));
  async function publish(outcome: string, brief: string, exitCode: number) {
    await writeFile(
      path.join(root, "result"),
      JSON.stringify([
        { type: "assistant", message: "private detail" },
        { type: "result", subtype: "success", is_error: false, result: brief },
      ]),
    );
    await run(
      "Publish or update the conflict analysis",
      {
        EXPECTED_HEAD: before.head_sha!,
        EXPECTED_TREE: before.tree_hash!,
        EXPECTED_INDEX: before.index_hash!,
        EXECUTION_FILE: "result",
        CLAUDE_OUTCOME: outcome,
      },
      exitCode,
    );
    return JSON.parse(await read("comments")) as typeof comments;
  }
  return { publish, read };
}

test("success, failure and retry share one analysis without editing other comments", async () => {
  const unrelated = [
    { id: 1, user: { id: 7 }, body: `${analysisMarker}\nCopied by another author` },
    { id: 2, user: actionsBot, body: "Build report" },
  ];
  const { publish, read } = await analysisFixture(unrelated);
  const first = await publish("success", "First brief", 0);
  expect(first).toEqual([
    ...unrelated,
    { id: 91, user: actionsBot, body: `${analysisMarker}\n## 上游衝突分析\n\nFirst brief\n` },
  ]);
  const failed = await publish("failure", "private detail", 1);
  expect(failed.slice(0, 2)).toEqual(unrelated);
  expect(failed).toHaveLength(3);
  expect(failed[2]?.id).toBe(91);
  expect(failed[2]?.body).toContain("Analysis failed");
  expect(failed[2]?.body).toContain("https://example.invalid/owner/repo/actions/runs/1");
  expect(failed[2]?.body).toContain("First brief");
  expect(failed[2]?.body).not.toContain("private detail");
  expect(await read("summary")).toContain("Analysis failed");
  const retry = await publish("success", "Updated brief", 0);
  expect(retry).toEqual([
    ...unrelated,
    { id: 91, user: actionsBot, body: `${analysisMarker}\n## 上游衝突分析\n\nUpdated brief\n` },
  ]);
  expect(await read("calls")).not.toMatch(/private detail|--edit-last|pr close|git push/);
});

test("blank retries retain the legacy brief and leave a later bot comment untouched", async () => {
  const older = { id: 3, user: actionsBot, body: "## 上游衝突分析\n\nPrevious brief\n" };
  const later = { id: 4, user: actionsBot, body: "Unrelated automation" };
  const { publish } = await analysisFixture([older, later]);
  const failed = await publish("success", "  \n", 1);
  expect(failed[0]?.body).toContain(older.body);
  expect(failed[0]?.body).toContain("Analysis failed");
  expect(failed[1]).toEqual(later);
  expect(await publish("success", "", 1)).toEqual(failed);
});

test("ambiguous analysis comments stop publication without writing", async () => {
  const comments = [1, 2].map((id) => ({
    id,
    user: actionsBot,
    body: `${analysisMarker}\nBrief ${id}`,
  }));
  const { publish, read } = await analysisFixture(comments);
  expect(await publish("success", "Updated brief", 1)).toEqual(comments);
  expect(await read("calls")).not.toMatch(/--method|pr comment/);
});

test("clean sync fast-forwards only the candidate returned for verification", async () => {
  const { run, read } = await syncFixture();
  const result = await run("merge", { CLEAN: "yes", HEAD_SHA: "verified" });
  expect(result.mode).toBe("clean");
  expect(result.candidate_sha).toBe("verified");
  expect(result.upstream_sha).toBe(latest);
  await run("Fast-forward main to the verified candidate", {
    CANDIDATE_SHA: result.candidate_sha!,
    CANDIDATE_REF: result.candidate_ref!,
    UPSTREAM_SHA: result.upstream_sha!,
    HEAD_SHA: "verified",
  });
  const calls = await read("calls");
  expect(calls).toContain("git push origin HEAD:refs/heads/chore/sync-upstream-1-1");
  expect(calls).toContain("git push origin verified:refs/heads/main");
  expect(calls).toContain("git push origin --delete chore/sync-upstream-1-1");
  expect(calls).not.toMatch(/gh (api|pr create|pr comment)/);
});

test("publication rechecks main after image verification before pushing tags", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "lilac-image-push-"));
  temporaryRoots.push(root);
  await writeFile(
    path.join(root, "git"),
    '#!/bin/sh\nprintf "%s\\trefs/heads/main\\n" "$MAIN_SHA"\n',
    { mode: 0o755 },
  );
  const pushes = path.join(root, "pushes");
  await writeFile(path.join(root, "docker"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$PUSHES"\n', {
    mode: 0o755,
  });
  const child = Bun.spawn(
    ["bash", "-eu", "-o", "pipefail", "-c", await imageStep("Push verified image tags")],
    {
      env: {
        ...process.env,
        PATH: `${root}:${process.env.PATH}`,
        MAIN_SHA: "newer-main",
        PUBLISH_SHA: "verified-candidate",
        IMAGE_TAGS: "image:catalina\nimage:latest",
        PUSHES: pushes,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(await child.exited).toBe(1);
  expect(await Bun.file(pushes).exists()).toBe(false);
});
