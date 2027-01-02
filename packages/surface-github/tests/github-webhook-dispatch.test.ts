import { describe, expect, it } from "bun:test";
import type { LilacBus } from "@stanley2058/lilac-event-bus";
import { createLogger } from "@stanley2058/lilac-utils";
import { Result } from "better-result";
import { NO_REPLY_TOKEN } from "@stanley2058/lilac-surface-contracts/reply-directive";
import {
  decodeGithubWebhookEvent,
  githubWebhookApi,
  handleEvent,
} from "../src/webhook/github-webhook-server";
import {
  getGithubAck,
  getGithubRequestMeta,
  clearGithubRequest,
  getGithubLatestRequestForSession,
} from "../src/github-state";

function fixture() {
  const publications: Array<{ payload: Record<string, unknown>; headers: Record<string, string> }> =
    [];
  const pages: number[] = [];
  const deleted: number[] = [];
  const posted: string[] = [];
  let duplicate = false;
  let sha = "head-1";
  const api: typeof githubWebhookApi = {
    ...githubWebhookApi,
    getIssue: async () => ({ title: "issue", body: null, comments: 91 }),
    getPullRequest: async () => ({
      title: "PR",
      body: null,
      head: { sha, ref: "branch" },
      base: { ref: "main" },
    }),
    listIssueComments: async ({ page }) => {
      pages.push(page ?? 1);
      return [];
    },
    addEyesReactionToIssue: async () => 42,
    addEyesReactionToIssueComment: async () => 43,
    deleteIssueCommentReactionById: async ({ reactionId }) => {
      deleted.push(reactionId);
    },
    deleteIssueReactionById: async ({ reactionId }) => {
      deleted.push(reactionId);
    },
    hasGithubCollaboratorPermission: async () => true,
    createIssueComment: async ({ body }) => {
      posted.push(body);
      return { id: 900 };
    },
  };
  const bus = {
    publish: async (
      _type: string,
      payload: Record<string, unknown>,
      options: { headers: Record<string, string> },
    ) => {
      publications.push({ payload, headers: options.headers });
      return Result.ok({ duplicate });
    },
  } as unknown as LilacBus;
  const repo = `webhook-test/${crypto.randomUUID()}`;
  const run = (event: string, payload: unknown, deliveryId: string = crypto.randomUUID()) =>
    handleEvent({
      bus,
      api,
      logger: createLogger({ module: "webhook-dispatch-test" }),
      event,
      projected: decodeGithubWebhookEvent(event, payload),
      botLogins: ["lilac"],
      deliveryId,
    });
  const comment = {
    action: "created",
    repository: { full_name: repo },
    issue: { number: 1 },
    comment: {
      id: 123,
      body: "/lilac hello",
      author_association: "OWNER",
      user: { login: "stanley" },
    },
  };
  const review = {
    action: "review_requested",
    repository: { full_name: repo },
    pull_request: { number: 1, head: { sha } },
    requested_reviewer: { login: "lilac" },
    sender: { login: "stanley" },
  };
  return {
    setDuplicate: () => {
      duplicate = true;
    },
    api,
    pages,
    deleted,
    posted,
    publications,
    run,
    comment,
    review,
    session: `${repo}#1`,
    changeHead: () => {
      sha = "head-2";
    },
  };
}

describe("GitHub webhook dispatch", () => {
  it("explains automatic issue replies and the successful manual publication sentinel", async () => {
    const f = fixture();
    const result = await f.run("issue_comment", f.comment);
    const prompt = JSON.stringify(f.publications[0]?.payload.messages);
    expect(prompt).toContain("Lilac automatically publishes your final response");
    expect(prompt).toContain(
      "You may still perform GitHub write operations required by the user's task",
    );
    expect(prompt).toContain(
      "Do not use `gh`, GitHub APIs, or `surface.messages.send` to publish the same final answer",
    );
    expect(prompt).toContain(`return exactly ${NO_REPLY_TOKEN} and nothing else`);
    clearGithubRequest(result.requestId!);
  });

  it("suppresses successful manual review echoes and keeps fallback replies", async () => {
    const f = fixture();
    const result = await f.run("pull_request", f.review);
    const prompt = JSON.stringify(f.publications[0]?.payload.messages);
    expect(prompt).toContain("After a successful review submission");
    expect(prompt).toContain(`return exactly ${NO_REPLY_TOKEN} and nothing else`);
    expect(prompt).toContain(
      "If the head SHA changed or no review was submitted, return an explanatory final response",
    );
    expect(prompt).toContain("Do not also publish the review");
    clearGithubRequest(result.requestId!);
  });

  it("owns the latest issue request without fetching thread comments", async () => {
    const f = fixture();
    const result = await f.run("issue_comment", f.comment, "delivery-one");
    expect(f.pages).toEqual([]);
    expect(getGithubLatestRequestForSession(f.session)).toBe(result.requestId);
    expect(f.publications[0]?.payload.raw).toMatchObject({
      authenticatedActor: { platform: "github", userId: "stanley" },
    });
    clearGithubRequest(result.requestId!);
  });
  it.each(["/lilac", "@lilac"])("keeps the full request after %s", async (trigger) => {
    const f = fixture();
    const request = `Check this log:\n${"x".repeat(4_250)}\nOnly report failures.`;
    const body = `~~~text\nbuild failed\n~~~\n${trigger} ${request}`;
    const comment = { ...f.comment.comment, body };
    const result = await f.run("issue_comment", { ...f.comment, comment });
    expect(f.publications[0]?.payload.messages).toEqual([
      { role: "user", content: expect.stringContaining(`@stanley: ${body}`) },
    ]);
    clearGithubRequest(result.requestId!);
  });
  it("includes issue details and tells the agent how to read comments on demand", async () => {
    const f = fixture();
    const repo = f.comment.repository.full_name;
    const issueUrl = `https://github.com/${repo}/issues/1`;
    const comment = { ...f.comment.comment, html_url: `${issueUrl}#issuecomment-123` };
    f.api.getIssue = async () => ({ title: "Crash", body: "On launch", html_url: issueUrl });
    const result = await f.run("issue_comment", { ...f.comment, comment });
    const prompt = JSON.stringify(f.publications[0]?.payload.messages);
    expect(prompt).toContain(`GitHub thread: ${issueUrl}`);
    expect(prompt).toContain(`Trigger: ${comment.html_url}`);
    expect(prompt).toContain("Title: Crash");
    expect(prompt).toContain("On launch");
    expect(prompt).not.toContain("Recent comments:");
    expect(prompt).toContain("surface.messages.list");
    expect(prompt).toContain(`gh api --paginate repos/${repo}/issues/1/comments`);
    clearGithubRequest(result.requestId!);
  });
  it("restores newer request ownership on delayed durable duplicate", async () => {
    const f = fixture();
    const old = await f.run("issue_comment", f.comment, "old");
    const newer = await f.run(
      "issue_comment",
      { ...f.comment, comment: { ...f.comment.comment, id: 456 } },
      "newer",
    );
    const ack = getGithubAck(newer.requestId!);
    f.setDuplicate();
    await f.run("issue_comment", f.comment, "old");
    expect(getGithubLatestRequestForSession(f.session)).toBe(newer.requestId);
    expect(getGithubRequestMeta(newer.requestId!)?.superseded).not.toBe(true);
    expect(getGithubAck(newer.requestId!)).toEqual(ack);
    expect(f.deleted).toEqual([]);
    clearGithubRequest(old.requestId!);
    clearGithubRequest(newer.requestId!);
  });
  it("removes the acknowledgement when issue setup fails", async () => {
    const f = fixture();
    f.api.getIssue = async () => {
      throw new Error("issue unavailable");
    };
    await expect(f.run("issue_comment", f.comment)).rejects.toThrow("issue unavailable");
    expect(f.deleted).toEqual([43]);
    expect(getGithubLatestRequestForSession(f.session)).toBeUndefined();
  });
  it("says so when a request cannot start", async () => {
    const f = fixture();
    f.api.getIssue = async () => {
      throw new Error("issue unavailable");
    };
    await expect(f.run("issue_comment", f.comment)).rejects.toThrow("issue unavailable");
    expect(f.posted).toEqual([expect.stringContaining("@stanley: I could not start on this.")]);
  });
  it("does not call a person untrusted when GitHub cannot tell", async () => {
    const f = fixture();
    f.api.hasGithubCollaboratorPermission = async () => {
      throw new Error("permission unavailable");
    };
    const comment = { ...f.comment.comment, author_association: "CONTRIBUTOR" };
    await expect(f.run("issue_comment", { ...f.comment, comment })).rejects.toThrow(
      "permission unavailable",
    );
    expect(f.posted).toEqual([expect.stringContaining("I could not start on this.")]);
  });
});
