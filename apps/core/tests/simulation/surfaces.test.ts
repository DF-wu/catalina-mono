import { expect, setDefaultTimeout, test } from "bun:test";
import { RecordedChooser, type Decisions } from "./engine/decisions";
import { runCase, type Parameters } from "./engine/run-case";
import { loadProduction } from "./production";
import { scenarioNamed } from "./scenarios";

setDefaultTimeout(30_000);

const production = await loadProduction();
const scenario = scenarioNamed("surfaces");
/** What the traces of these cases have to say, without the rest. */
const TOLD =
  /^(?:owner has|relay |(?:ask-1|channel-1\/message-1\d*) .*ended|core#1 (?:orchestrate|context|schedule) \S+ (?:gives|fails)|chat has reply-\d in channel-1 for message-1)/u;
/** The result of a tool has IDs, of which the stories need none. */
const RESULT = /^core#1 (\w+) (\S+) gives .*?"(?:disposition|status|title)":"([^"]+)".*$/u;

type Story = {
  readonly what: string;
  readonly parameters?: Parameters;
  readonly decisions: Decisions;
  readonly history: readonly string[];
};

const LINKED = "owner has linked user";
const COMPLETED = "ask-1 uses the tool 1 times ended: completed";
const TOOL = "tool:ask-1/tool-1";
/** The run on Discord goes on for longer than the one in the web needs to reach it. */
const AT_WORK = { "time:core#1>model-1": 8_000 };

const DENIED =
  "core#1 orchestrate ask-1/tool-1/3 fails Cannot message or stop a thread on another surface";
const FINISHED = "channel-1/message-1 ended: completed";
const ANSWER = "chat has reply-1 in channel-1 for message-1";

test.each<Story>([
  {
    what: "linking an account does not let the web start a Discord run",
    decisions: { [TOOL]: "relays" },
    history: [LINKED, FINISHED, ANSWER, DENIED, COMPLETED],
  },
  {
    what: "the web cannot steer the Discord run that is at work",
    decisions: { ...AT_WORK, "tools:message-1": 1, [TOOL]: "steers" },
    history: [LINKED, DENIED, COMPLETED, FINISHED, ANSWER],
  },
  {
    what: "the web cannot stop the Discord run that is at work",
    decisions: { ...AT_WORK, [TOOL]: "stops-discord" },
    history: [LINKED, DENIED, COMPLETED, FINISHED, ANSWER],
  },
  {
    what: "the web cannot send without an account",
    parameters: { links: "nobody" },
    decisions: { [TOOL]: "relays" },
    history: [FINISHED, ANSWER, DENIED, COMPLETED],
  },
  {
    what: "the web rejects relay control before asking the account provider",
    parameters: { provider: "outages" },
    decisions: { [TOOL]: "relays" },
    history: [LINKED, FINISHED, ANSWER, DENIED, COMPLETED],
  },
  {
    what: "a rejected web relay creates no Discord post even when the chat can lose replies",
    parameters: { chat: "outages" },
    decisions: { [TOOL]: "continues-a-thread" },
    history: [LINKED, FINISHED, ANSWER, DENIED, COMPLETED],
  },
  {
    what: "a Discord run needs independent authority to read Native",
    decisions: {
      "tools:message-1": 1,
      "tool:channel-1/message-1/tool-1": "reads-native",
      [TOOL]: "relays",
    },
    history: [
      LINKED,
      "core#1 context channel-1/message-1/tool-1/1 fails This run cannot read native:<id>",
      FINISHED,
      ANSWER,
      "core#1 orchestrate ask-1/tool-1/4 fails Cannot message or stop a thread on another surface",
      COMPLETED,
    ],
  },
])("$what", async ({ parameters, decisions, history }) => {
  const chooser = new RecordedChooser(decisions);
  const run = await runCase({
    scenario,
    production,
    parameters: { ...scenario.exhaustive[0]!, ...parameters },
    chooser,
    sharedHost: true,
  });
  expect(run.outcome).toEqual({ kind: "passed" });
  if (parameters?.provider === "outages")
    expect(run.decisions).not.toHaveProperty("link:core#1 accounts of owner");
  if (parameters?.chat === "outages")
    expect(run.decisions).not.toHaveProperty("post:core#1>discord/create(channel-1)~2");
  expect(Object.keys(decisions).filter((key) => !(key in run.decisions))).toEqual([]);
  const told = run.trace
    .map((line) => line.replace(/^\d+ /u, "").trim())
    .filter((line) => TOLD.test(line));
  expect(
    told.map((line) =>
      line
        .replace(RESULT, "$1 $2: $3")
        .replace(/cannot read native:[0-9a-f-]+$/u, "cannot read native:<id>"),
    ),
  ).toEqual([...history]);
});

test("the heartbeat sees what its owner has planned on both surfaces", async () => {
  const decisions = {
    [TOOL]: "plans-a-run",
    "tools:message-1": 1,
    "tool:channel-1/message-1/tool-1": "plans-a-run",
  };
  const run = await runCase({
    scenario,
    production,
    parameters: { ...scenario.exhaustive[0]!, heartbeat: "often" },
    chooser: new RecordedChooser(decisions),
    sharedHost: true,
  });
  expect(run.outcome).toEqual({ kind: "passed" });
  const look = run.trace.find((line) => line.includes("core#1 schedule look/schedules gives"));
  expect(look).toContain('"title":"ask-1/tool-1/5"');
});
