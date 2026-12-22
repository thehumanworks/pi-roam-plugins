import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { register } from "../index.ts";
import { CHECK, CLOCK, CURRENT_TIME, SLEEP } from "../cli/tools.ts";
import { ASTRA_BASE } from "../core/astra.ts";
import { MAX_SLEEP_MS, WINDOW_MS } from "../core/budget.ts";

const astra = { provider: "openai", api: "openai-responses", id: "gpt-6.3-astra", baseUrl: ASTRA_BASE };
const other = { provider: "other", api: "other", id: "local-model", baseUrl: "https://other.invalid" };
const payload = { model: astra.id, input: [], reasoning: { effort: "max" } };
const answer = { role: "assistant", content: [{ type: "text", text: "Result" }], stopReason: "stop" };
const boundary = { outcome: "completed", context: { llmMessages: [answer], pendingMessages: [] } };

// Only the host boundary is dynamic. Production registration is checked against Pi's declarations.
function host(model = astra, flag = true, oauth = false) {
  type Handler = (...args: any[]) => any;
  const events = new Map<string, Handler>();
  let command: Handler;
  let clock: Handler;
  let check: Handler;
  let currTime: Handler;
  let sleep: Handler;
  let tools = ["read"];
  let time = 0;
  const messages: string[] = [];
  const ctx = {
    sessionManager: { getSessionId: () => "test" },
    modelRegistry: {
      isUsingOAuth: () => oauth,
      getRegisteredProviderIds: (): string[] => [],
      getProvider: () => ({ auth: { oauth: { isSubscription: true } } }),
      refresh: async () => ({ aborted: false, errors: new Map() }),
    },
    model, hasUI: true, aborts: 0, pending: false, signal: new AbortController().signal,
    abort() { ctx.aborts++; },
    hasPendingMessages: () => ctx.pending,
    ui: {
      status: undefined as string | undefined,
      setStatus(_key: string, text: string | undefined) { ctx.ui.status = text; },
      notify(text: string) { messages.push(text); },
    },
  };
  const pi = {
    events: { on: () => () => {} },
    on(name: string, handler: Handler) { events.set(name, handler); },
    registerCommand(name: string, options: { handler: Handler }) {
      assert.equal(name, "persistent");
      command = options.handler;
    },
    registerFlag() {},
    getFlag: (name: string) => name === "persistent" && flag,
    getSettings: () => ({}),
    getAllTools: () => [CLOCK, CHECK, CURRENT_TIME, SLEEP].map(name => ({ name })),
    getActiveTools: () => tools,
    setActiveTools: (names: string[]) => { tools = names; },
    registerTool(options: { name: string; execute: Handler; defaultActive: boolean }) {
      assert.equal(options.defaultActive, false);
      if (options.name === CHECK) check = options.execute;
      if (options.name === CLOCK) clock = options.execute;
      if (options.name === CURRENT_TIME) currTime = options.execute;
      if (options.name === SLEEP) sleep = options.execute;
    },
  };
  register(pi as unknown as ExtensionAPI, () => time);
  const emit = (name: string, event = {}) => events.get(name)?.({ type: name, ...event }, ctx);
  const request = (body: unknown = payload) => emit("before_provider_request", { payload: body });
  const begin = (messageType = "user") => emit("before_agent_start", { messageType, systemPromptOptions: { selectedTools: tools } });
  emit("session_start");
  return {
    emit, ctx, request, begin, messages, tools: pi.getActiveTools,
    command: (arg: string) => command(arg, ctx),
    tick: (ms: number) => { time += ms; },
    check: (criterion = "Balance", signal?: AbortSignal) => check("c", {
      criterion, evidence: "Different totals", nextCheck: "Verify refunds",
    }, signal, undefined, ctx),
    clock: (waitSeconds = 0) => clock("id", { waitSeconds }, undefined, undefined, ctx),
    currTime: () => currTime("id", {}, undefined, undefined, ctx),
    sleep: (duration_ms: number, signal?: AbortSignal) => sleep("id", { duration_ms }, signal, undefined, ctx),
  };
}

test("inert until enabled, session-local, no automatic run for extension messages", async () => {
  const h = host(astra, false);
  h.begin();
  assert.equal(h.request(), undefined);
  assert.equal(h.emit("context_with_system", { messages: [] }), undefined);
  await h.command("invalid");
  assert.match(h.messages.at(-1)!, /Usage/);
  await h.command("on");
  await h.command("status");
  assert.match(h.messages.at(-1)!, /native ready/);
  h.begin("custom");
  assert.equal(h.request(), undefined);
  h.begin();
  assert.equal(h.request().reasoning.experimental.persistent.deadline, "24h");
  assert.equal(h.emit("agent_before_settle", boundary), undefined);
  assert.deepEqual(h.emit("cache_warming_decision"), { action: "stop" });
  await h.command("");
  assert.equal(h.ctx.aborts, 1);
  assert.equal(h.request(), undefined);
  assert.equal(h.ctx.ui.status, undefined);
  h.emit("session_start");
  assert.equal(h.ctx.ui.status, undefined);
});

test("native replay and cutoff survive tool transitions, retries and compaction, then clear on settlement", () => {
  const h = host();
  h.begin();
  h.request();
  const stream = (data: unknown, provider = astra.provider) =>
    h.emit("provider_stream_event", { provider, api: astra.api, model: astra.id, data });
  const deadline = { type: "reasoning_deadline", id: "rd", deadline: new Date(1000).toISOString() };
  const call = { type: "function_call", id: "fc", call_id: "c", name: "read", arguments: "{}" };
  stream({ type: "response.created", response: { id: "r" } });
  stream({ type: "response.created", response: { id: "wrong" } }, "other");
  stream({ type: "response.completed", response: { id: "r", output: [deadline, call] } });
  h.emit("message_end", { message: { ...answer, provider: astra.provider, responseId: "r", stopReason: "toolUse" } });
  h.emit("agent_end");
  h.emit("session_compact");
  h.tick(999);
  h.begin();
  assert.deepEqual(h.request({ ...payload, input: [call] }).input, [deadline, call]);
  h.tick(1);
  assert.equal(h.request(), undefined);
  assert.equal(h.ctx.aborts, 1);
  h.emit("agent_settled");
  h.begin();
  assert.deepEqual(h.request().input, []);
  h.emit("session_shutdown");
  assert.equal(h.request(), undefined);
});

test("local flow adds time per request, settles immediately, keeps user tools and wakes on disable", async () => {
  const h = host(other);
  h.begin();
  assert.deepEqual(h.tools(), ["read", CLOCK, CHECK]);
  assert.equal(h.request(), undefined);
  const original = [{ role: "system", content: "keep" }, { role: "user", content: "go" }];
  const projected = h.emit("context_with_system", { messages: original }).messages;
  assert.deepEqual(projected.slice(0, 2), original);
  assert.equal(original.length, 2);
  assert.match(projected.at(-1).content, /Persistent reasoning/);
  h.ctx.pending = true;
  assert.equal(h.emit("agent_before_settle", boundary), undefined);
  h.ctx.pending = false;
  assert.equal(h.emit("agent_before_settle", boundary), undefined);
  assert.doesNotMatch(h.emit("context_with_system", { messages: original }).messages.at(-1).content, /Final verification/);
  h.tools().push("added");
  h.emit("agent_settled");
  assert.deepEqual(h.tools(), ["read", "added"]);
  await assert.rejects(h.clock(), /No portable/);
  h.begin();
  assert.equal((await h.clock()).details.remainingSeconds, 86400);
  const waiting = h.clock(30);
  await h.command("off");
  await assert.rejects(waiting, { name: "AbortError" });
  assert.equal(h.emit("agent_before_settle", boundary), undefined);
});

test("expiry, abort, provider switches and invalid payloads cannot trigger fallback or review", () => {
  const h = host(other);
  h.tools().length = 0;
  h.begin();
  assert.deepEqual(h.tools(), []);
  h.tick(WINDOW_MS);
  assert.equal(h.emit("agent_before_settle", boundary), undefined);
  h.emit("agent_settled");
  h.begin();
  h.ctx.signal = AbortSignal.abort();
  assert.equal(h.emit("agent_before_settle", boundary), undefined);
  h.emit("session_tree");
  assert.equal(h.emit("context_with_system", { messages: [] }), undefined);

  const native = host();
  native.begin();
  native.ctx.model = other;
  assert.equal(native.request(), undefined);
  assert.equal(native.ctx.aborts, 1);
  native.emit("agent_settled");
  native.ctx.model = astra;
  native.begin();
  assert.equal(native.request({ ...payload, model: "wrong" }), undefined);
  assert.equal(native.ctx.aborts, 2);
});

test("a missing first cutoff is surfaced once, and server expiry stops further requests", () => {
  const h = host();
  h.begin();
  h.request();
  const message = { ...answer, provider: astra.provider, responseId: "r" };
  h.emit("message_end", { message });
  h.emit("message_end", { message });
  assert.equal(h.messages.filter(text => text.includes("unconfirmed")).length, 1);
  const stream = (data: unknown) => h.emit("provider_stream_event", { ...astra, model: astra.id, data });
  stream({ type: "response.created", response: { id: "r" } });
  stream({ type: "response.incomplete", response: {
    id: "r", incomplete_details: { reason: "reasoning_deadline_exceeded" },
  } });
  h.emit("message_end", { message: { ...message, stopReason: "error" } });
  assert.match(h.messages.at(-1)!, /reasoning_deadline_exceeded/);
  assert.equal(h.request(), undefined);
  assert.equal(h.ctx.aborts, 1);
});

test("a native continuation stops if the endpoint, session or login method changes mid-task", () => {
  for (const change of ["endpoint", "session", "login"]) {
    const h = host({ ...astra });
    h.begin();
    assert.ok(h.request());
    if (change === "endpoint") Object.assign(h.ctx.model, { baseUrl: "https://other.invalid" });
    if (change === "session") h.ctx.sessionManager.getSessionId = () => "other";
    if (change === "login") h.ctx.modelRegistry.isUsingOAuth = () => true;
    assert.equal(h.request(), undefined, change);
    assert.equal(h.ctx.aborts, 1, change);
    assert.match(h.ctx.ui.status!, /incompatible/);
  }
});

test("other ChatGPT adapters and models retain the portable route", async () => {
  for (const model of [{ ...astra, id: "gpt-6.2-sol" }, { ...astra, provider: "openai-codex", api: "openai-codex-responses" }]) {
    const h = host(model);
    h.ctx.modelRegistry.isUsingOAuth = () => true;
    await h.command("status");
    assert.match(h.messages.at(-1)!, /local ready/);
    h.begin();
    assert.ok(h.tools().includes(CLOCK));
    assert.equal(h.request(), undefined);
    assert.match(h.emit("context_with_system", { messages: [] }).messages[0].content, /Deadline \(UTC\)/);
    assert.equal(h.emit("agent_before_settle", boundary), undefined);
    h.emit("agent_settled");
    assert.deepEqual(h.tools(), ["read"]);
  }
});

test("signed-in Astra uses only the Codex contract and keeps its cutoff through retries and compaction", async () => {
  const h = host(astra, false, true);
  await assert.rejects(h.currTime(), /No active/);
  await h.command("on");
  assert.match(h.messages.at(-1)!, /codex ready/);
  h.begin();
  assert.deepEqual(h.tools(), ["read", CURRENT_TIME, SLEEP]);
  assert.equal(h.emit("context_with_system", { messages: [] }), undefined);
  assert.deepEqual(h.request().reasoning, { effort: "disabled" });
  assert.match(h.request().input.at(-1).content, /deadline is 1970-01-02 00:00:00 UTC/);
  assert.equal((await h.currTime()).content[0].text, "It is 1970-01-01 00:00:00 UTC.");
  await assert.rejects(h.clock(), /No portable/);
  await assert.rejects(h.check(), /No check/);
  h.emit("agent_end");
  h.emit("session_compact");
  h.emit("input", { text: "Keep going" });
  h.tick(WINDOW_MS - 1);
  h.begin();
  const reminder = h.request().input.at(-1).content;
  assert.match(reminder, /deadline is 1970-01-02 00:00:00 UTC/);
  assert.match(reminder, /It is 1970-01-01 23:59:59 UTC/);
  h.tick(1);
  assert.equal(h.request(), undefined);
  assert.equal(h.ctx.aborts, 1);
  assert.match(h.ctx.ui.status!, /expired/);
  assert.equal(h.emit("tool_call").block, true);
  h.emit("agent_settled");
  assert.deepEqual(h.tools(), ["read"]);
  assert.deepEqual(h.emit("cache_warming_decision"), { action: "stop" });
  h.begin();
  assert.match(h.request().input.at(-1).content, /deadline is 1970-01-03 00:00:00 UTC/);
});

test("Codex clock is bounded and only runs while selected; queued input wakes sleep", async () => {
  const h = host(astra, true, true);
  h.begin();
  for (const ms of [-1, 0, 1.5, MAX_SLEEP_MS + 1, NaN, Infinity]) await assert.rejects(h.sleep(ms), /integer/);
  h.ctx.pending = true;
  assert.match((await h.sleep(MAX_SLEEP_MS)).content[0].text, /interrupted/);
  h.tools().length = 0;
  await assert.rejects(h.sleep(0), /No active/);
  await assert.rejects(h.currTime(), /No active/);
  h.emit("agent_settled");
  h.begin();
  assert.deepEqual(h.tools(), []);
  assert.ok(!h.request().tools);
  h.tick(WINDOW_MS);
  await assert.rejects(h.currTime(), /No active/);
  assert.equal(h.ctx.aborts, 1);
});

for (const action of ["off", "signal", "agent", "model", "settle", "shutdown", "expiry"]) {
  test(`Codex sleep releases its timer on ${action}`, async () => {
    const h = host(astra, true, true);
    const cancel = new AbortController();
    h.ctx.signal = cancel.signal;
    h.begin();
    const tool = new AbortController();
    const pending = h.sleep(MAX_SLEEP_MS, tool.signal);
    if (action === "off") await h.command("off");
    if (action === "signal") tool.abort();
    if (action === "agent") cancel.abort();
    if (action === "model") { h.ctx.model = other; h.emit("model_select"); }
    if (action === "settle") h.emit("agent_settled");
    if (action === "shutdown") h.emit("session_shutdown");
    if (action === "expiry") { h.tick(WINDOW_MS); h.request(); }
    await assert.rejects(pending, { name: "AbortError" });
  });
}

for (const change of ["key", "session", "model", "provider", "endpoint", "api", "override", "subscription", "unknown"]) {
  test(`Codex blocks a change to ${change}, even after settlement`, async () => {
    const h = host({ ...astra }, true, true);
    h.begin();
    assert.deepEqual(h.request().reasoning, { effort: "disabled" });
    if (change === "key") h.ctx.modelRegistry.isUsingOAuth = () => false;
    if (change === "session") h.ctx.sessionManager.getSessionId = () => "new";
    if (change === "model") h.ctx.model.id = "gpt-6.2-sol";
    if (change === "provider") h.ctx.model = other;
    if (change === "endpoint") h.ctx.model.baseUrl = ASTRA_BASE + "/";
    if (change === "api") h.ctx.model.api = "openai-completions";
    if (change === "override") h.ctx.modelRegistry.getRegisteredProviderIds = () => ["openai"];
    if (change === "subscription") h.ctx.modelRegistry.getProvider = () => ({ auth: { oauth: { isSubscription: false } } });
    if (change === "unknown") h.ctx.modelRegistry.isUsingOAuth = () => { throw new Error("unavailable"); };
    assert.equal(h.request(), undefined);
    assert.equal(h.ctx.aborts, 1);
    assert.match(h.ctx.ui.status!, /incompatible/);
    h.emit("agent_settled", { aborted: true });
    h.emit("session_tree");
    await h.command("on");
    assert.match(h.messages.at(-1)!, /codex blocked/);
    h.begin();
    assert.equal(h.ctx.aborts, 2);
    assert.equal(h.request(), undefined);
    await assert.rejects(h.check(), /No check/);
    assert.deepEqual(h.tools(), ["read"]);
  });
}

test("the flag pins ChatGPT before the first task; only an explicit off can switch to API-key billing", async () => {
  const h = host(astra, true, true);
  h.ctx.modelRegistry.isUsingOAuth = () => false;
  h.begin();
  assert.equal(h.ctx.aborts, 1);
  assert.equal(h.request(), undefined);
  h.emit("agent_settled");
  await h.command("off");
  await h.command("on");
  h.begin();
  assert.equal(h.request().reasoning.experimental.persistent.deadline, "24h");
});

test("a signed-in Astra selection with a different endpoint or adapter never starts portable persistence", () => {
  for (const model of [{ ...astra, baseUrl: other.baseUrl }, { ...astra, api: other.api }]) {
    const h = host(model, true, true);
    assert.match(h.ctx.ui.status!, /codex blocked/);
    h.begin();
    assert.deepEqual(h.tools(), ["read"]);
    assert.equal(h.ctx.aborts, 1);
    assert.equal(h.request(), undefined);
  }
});

test("a failed Pi auth refresh cannot proceed with an unconfirmed login", async () => {
  const h = host(astra, true, true);
  h.begin();
  h.ctx.modelRegistry.refresh = async () => { throw new Error("private diagnostic"); };
  await h.emit("before_provider_headers", { headers: {} });
  assert.equal(h.ctx.aborts, 1);
  assert.equal(h.request(), undefined);
  assert.doesNotMatch(h.messages.join(""), /private diagnostic/);
});

test("a one-token Pi window produces guidance only for an enabled user prompt", () => {
  const tiny = { ...other, contextWindow: 2600 };
  const off = host(tiny, false);
  off.begin();
  assert.deepEqual(off.messages, []);
  const h = host(tiny);
  h.begin("custom");
  assert.deepEqual(h.messages, []);
  h.begin();
  h.begin();
  assert.equal(h.messages.length, 1);
  assert.match(h.messages[0]!, /4,096-token margin/);
  assert.match(h.ctx.ui.status!, /local/);
});

test("native carry requires a final answer, matching selection and unchanged active session", async () => {
  const prompt = { role: "user", content: "first task" };
  const answer = { type: "message", role: "assistant", phase: "final_answer", id: "msg", content: [] };
  const window = { type: "compaction", encrypted_content: "window" };
  for (const action of ["keep", "abort", "off", "model", "tree", "session", "edit", "answer", "auth", "manual", "partial"]) {
    const h = host();
    h.begin();
    h.request({ ...payload, input: [prompt] });
    const stream = (data: unknown) => h.emit("provider_stream_event", { ...astra, model: astra.id, data });
    const cutoff = { type: "reasoning_deadline", deadline: new Date(1000).toISOString() };
    stream({ type: "response.created", response: { id: "r" } });
    stream({ type: "response.completed", response: { id: "r", output: [
      cutoff, window, action === "partial" ? { ...answer, phase: "commentary" } : answer,
    ] } });
    h.emit("message_end", { message: { role: "assistant", provider: astra.provider, responseId: "r", stopReason: "stop" } });
    h.emit("agent_settled", { aborted: action === "abort" });
    if (action === "off") { await h.command("off"); await h.command("on"); }
    if (action === "model") h.emit("model_select");
    if (action === "tree") h.emit("session_tree");
    if (action === "session") h.ctx.sessionManager.getSessionId = () => "different";
    if (action === "auth") h.ctx.modelRegistry.isUsingOAuth = () => true;
    if (action === "manual") h.emit("session_compact");
    h.tick(5000); // The old deadline passed. The next prompt has a fresh budget.
    h.begin();
    const old = action === "edit" ? { ...prompt, content: "edited" } : prompt;
    const final = action === "answer" ? { ...answer, content: [{ text: "edited" }] } : answer;
    const next = { role: "user", content: "new task" };
    const request = h.request({ ...payload, input: [old, final, next] });
    if (action === "auth") {
      assert.deepEqual(request.reasoning, { effort: "disabled" });
      assert.ok(!request.input.includes(window));
      assert.match(h.ctx.ui.status!, /codex/);
      assert.ok(h.tools().includes(CURRENT_TIME));
    } else {
      assert.deepEqual(request.input, [action === "keep" ? window : old, final, next], action);
    }
  }
});

test("only fresh evidence rearms a check, even across compaction", async () => {
  const h = host(other);
  const result = (toolName: string, text: string, isError = false) =>
    ({ toolName, content: [{ type: "text", text }], isError });
  const turn = (...toolResults: unknown[]) => h.emit("turn_end", { outcome: "completed", entries: [], toolResults });
  h.begin();
  turn(result("read", "A"));
  assert.equal((await h.check()).details.decision, "self");
  h.emit("session_compact");
  turn(result("read", "A"), result(CLOCK, "time"), result("persistent_checkpoint", "ok"), result("read", "B", true));
  await assert.rejects(h.check("rephrased"), /No check/);
  turn(result("read", "B"));
  await h.check();
  turn(result(CHECK, "ok"), result("read", "C"));
  await assert.rejects(h.check(), /No check/);
  h.emit("message_end", { message: { role: "user", content: "Reconcile the adjusted total" } });
  await h.check();
  h.emit("agent_settled");
  await assert.rejects(h.check(), /No check/);
  h.begin();
  await h.check();
});

test("admission precedes reservation and duplicate checks cannot race", async () => {
  const h = host(other);
  h.begin();
  await assert.rejects(h.check("  "), /criterion/);
  await assert.rejects(h.check("goal", AbortSignal.abort()), { name: "AbortError" });
  h.ctx.pending = true;
  await assert.rejects(h.check(), /No check/);
  h.ctx.pending = false;
  const outcomes = await Promise.allSettled([h.check(), h.check()]);
  assert.deepEqual(outcomes.map(o => o.status), ["fulfilled", "rejected"]);
  h.emit("agent_settled");
  h.begin();
  h.tick(WINDOW_MS);
  await assert.rejects(h.check(), /No check/);
  assert.equal(h.ctx.aborts, 1);
});

for (const change of ["disable", "settle", "model", "steer", "expiry", "pending"]) {
  test(`a delayed verdict cannot override ${change}`, async () => {
    const h = host(other);
    const entered = Promise.withResolvers<AbortSignal>();
    const response = Promise.withResolvers<unknown>();
    const model = { provider: "openai", id: "gpt-6-luna" };
    Object.assign(h.ctx.modelRegistry, {
      findOfType: () => model,
      getAvailableOfType: async () => [model],
      classify(_model: unknown, _context: unknown, { signal }: { signal: AbortSignal }) {
        entered.resolve(signal);
        return response.promise;
      },
    });
    h.begin();
    const first = h.check();
    const signal = await entered.promise;
    await assert.rejects(h.check(), /No check/);
    if (change === "disable") await h.command("off");
    if (change === "settle") { h.emit("agent_settled"); h.begin(); }
    if (change === "model") h.emit("model_select");
    if (change === "steer") h.emit("input", { text: "Stop" });
    if (change === "expiry") h.tick(WINDOW_MS);
    if (change === "pending") h.ctx.pending = true;
    response.resolve({ stopReason: "stop", answers: { proceed: { type: "bool", probability: 1 } } });
    if (change === "expiry" || change === "pending") {
      assert.equal((await first).details.decision, "self");
      assert.equal(h.ctx.aborts, change === "expiry" ? 1 : 0);
    } else {
      await assert.rejects(first, { name: "AbortError" });
      assert.ok(signal.aborted);
    }
    if (change === "settle") {
      Reflect.deleteProperty(h.ctx.modelRegistry, "classify");
      assert.equal((await h.check()).details.decision, "self", "new turn must remain eligible");
    }
    assert.equal(h.emit("agent_before_settle", boundary), undefined);
  });
}

test("observing a ready selection never pins it, even for an unavailable login or a non-user event", async () => {
  for (const observation of ["status", "render", "custom", "unknown"]) {
    const h = host(other);
    h.ctx.model = astra;
    h.ctx.modelRegistry.isUsingOAuth = () => {
      if (observation === "unknown") throw new Error("not ready");
      return true;
    };
    if (observation === "render") h.emit("model_select");
    else if (observation === "custom") h.begin("custom");
    else {
      await h.command("status");
      assert.match(h.messages.at(-1)!, observation === "unknown" ? /codex blocked/ : /codex ready · ChatGPT sign-in/);
    }
    assert.equal(h.emit("cache_warming_decision"), undefined, observation);
    h.ctx.model = other;
    await h.command("status");
    assert.match(h.messages.at(-1)!, /local ready · portable approximation/);
    h.begin();
    assert.ok(h.tools().includes(CHECK));
    assert.equal(h.ctx.aborts, 0);
  }
});

test("only activation or a real user submission pins a newly selected ChatGPT route", async () => {
  for (const action of ["on", "toggle", "submission", "unknown"]) {
    const h = host(other, action === "submission");
    h.ctx.model = astra;
    h.ctx.modelRegistry.isUsingOAuth = () => {
      if (action === "unknown") throw new Error("no login information");
      return true;
    };
    if (action === "submission") {
      h.begin();
      assert.deepEqual(h.request().reasoning, { effort: "disabled" });
      h.emit("agent_settled");
    } else await h.command(action === "toggle" ? "" : "on");
    h.ctx.modelRegistry.isUsingOAuth = () => false;
    await h.command("status");
    assert.match(h.messages.at(-1)!, /codex blocked/);
    h.begin();
    assert.equal(h.ctx.aborts, 1);
    assert.equal(h.request(), undefined);
    assert.deepEqual(h.tools(), ["read"]);
  }
});

test("late login checks cannot stop a new task and an expired refresh cannot admit work", async () => {
  const failures = { off: 1, settle: 0, expiry: 1, switch: 1, abort: 0 };
  for (const [change, expected] of Object.entries(failures)) {
    const h = host(astra, true, true);
    const ready = Promise.withResolvers<{ aborted: boolean; errors: Map<string, Error> }>();
    h.ctx.modelRegistry.refresh = () => ready.promise;
    h.begin();
    const check = h.emit("before_provider_headers", { headers: {} });
    if (change === "off") await h.command("off");
    if (change === "settle") { h.emit("agent_settled"); h.begin(); }
    if (change === "expiry") h.tick(WINDOW_MS);
    if (change === "switch") h.ctx.modelRegistry.isUsingOAuth = () => false;
    if (change === "abort") h.ctx.signal = AbortSignal.abort();
    ready.resolve({ aborted: change === "settle" || change === "off", errors: new Map() });
    await check;
    assert.equal(h.ctx.aborts, expected, change);
    if (change === "settle") assert.deepEqual(h.request().reasoning, { effort: "disabled" });
    else assert.equal(h.request(), undefined);
  }
});

test("signed-in and hosted turns cannot run a portable check, even when a classifier is available", async () => {
  for (const signedIn of [true, false]) {
    const h = host(astra, true, signedIn);
    let lookups = 0;
    Object.assign(h.ctx.modelRegistry, {
      findOfType() { lookups++; return { id: "gpt-6-luna" }; },
      getAvailableOfType() { lookups++; return []; },
      classify() { lookups++; },
    });
    h.begin();
    assert.match(h.ctx.ui.status!, signedIn ? /ChatGPT sign-in/ : /hosted · API key/);
    await assert.rejects(h.check(), /No check/);
    assert.equal(lookups, 0);
    assert.ok(!h.tools().includes(CHECK));
    assert.ok(h.request());
  }
});
