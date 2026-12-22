// A real Durable scheduler over detached storage, with no network or account.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { createModels, createRegistry, defineDoc, defineExtension, fauxAssistantMessage, fauxProvider,
  fauxToolCall, Harness, LiveDoc, MemoryStorage } from "@earendil-works/pi-roam/v1/worker";
import { clockTools } from "../roam/clock.ts";
import { persistentHook } from "../roam/hooks.ts";
import { ModeDoc, setMode } from "../roam/session.ts";
import { ASTRA_BASE } from "../core/astra.ts";
import { activeDeadline, WINDOW_MS } from "../core/budget.ts";

class KeptStorage extends MemoryStorage {
  // A worker closes its handle, not the underlying data.
  override async close() {}
}

async function fixture({ baseUrl = ASTRA_BASE, now = Date.now, missingClock = false } = {}) {
  let loggedIn = true;
  const provider = "test-sign-in";
  const modelId = "gpt-6.3-astra";
  const approved = (id: string) => loggedIn && provider === id;
  const storage = new KeptStorage();
  const models = createModels();
  const fake = fauxProvider({provider, api:"openai-responses", models:[{id:modelId,reasoning:true}]});
  Object.assign(fake.models[0], { baseUrl });
  models.setProvider(fake.provider);
  const registry = createRegistry();
  const errors: unknown[] = [];
  let h: Harness;
  registry.install(defineExtension({name:"integration",
    tools: missingClock ? [] : clockTools(approved),
    hooks:[persistentHook({harness:()=>h,approved})]}));
  const open = async () => {
    h = await Harness.open(storage, {registry, models, now, onReport:e=>errors.push(e)}, ctx);
    return h.root(ctx, {agent:{model:{provider,modelId}}});
  };
  const conversation = await open();
  await setMode(h!,conversation.id,provider,ctx);
  const deadlines: number[] = [];
  const results: string[] = [];
  const step = (name?: string, duration = 0): Parameters<typeof fake.appendResponses>[0][number] =>
    async (context,options,_,model) => {
      const body = await options!.onPayload!({
        model:modelId, store:false, input:[], tools:["curr_time","sleep"].map(name=>({type:"function", name})),
      }, model) as { reasoning: {effort:string}; input: {content:string}[] };
      if (options!.signal?.aborted) throw Error("aborted");
      assert.equal(body.reasoning.effort,"disabled");
      assert.match(body.input.at(-1)!.content,/The task deadline is/);
      const state = await h.snapshot(ModeDoc, ctx);
      deadlines.push(state!.deadline);
      const last = context.messages.at(-1);
      if (last?.role==="toolResult") results.push(JSON.stringify(last.content));
      if (!name) return fauxAssistantMessage("done");
      return fauxAssistantMessage([{...fauxToolCall(name,name==="sleep"?{duration_ms:duration}:{}),namespace:"clock"}],{stopReason:"toolUse"});
    };
  return {
    conversation, fake, step, results, deadlines, errors,
    logout(){ loggedIn=false; },
    disable: () => setMode(h, conversation.id, "", ctx),
    active: async () => activeDeadline((await h.snapshot(ModeDoc, ctx))!,
      (await h.snapshot(LiveDoc, conversation.id, ctx))?.run?.first),
    state:()=>h.snapshot(ModeDoc,ctx),
    close:()=>h.close(ctx),
    async waitSleep() {
      for (let i=0;i<500;i++) {
        if (!h.wake().active && h.wake().at!==undefined) return;
        await delay(5);
      }
      throw new Error("Did not park: "+JSON.stringify([await h.snapshot(ModeDoc,ctx),errors.map(String)]));
    },
    async reopen() {
      await h.close(ctx);
      const restored=await open();
      h.resume();
      return restored;
    },
  };
}

test("a sleep survives worker restart; tool results keep the original turn deadline", async () => {
  const t=await fixture();
  try {
    t.fake.setResponses([t.step("sleep",300),t.step("curr_time"),t.step()]);
    const start=Date.now();
    await t.conversation.submit({type:"input",content:"test"},ctx);
    await t.waitSleep();
    const first=await t.state();
    assert.ok(first!.deadline >= start+WINDOW_MS);
    const reopened=await t.reopen();
    await reopened.waitForIdle(ctx);
    assert.deepEqual(t.errors,[]);
    assert.deepEqual(t.deadlines,[first!.deadline,first!.deadline,first!.deadline]);
    assert.match(t.results[0]!,/Awake/);
    assert.match(t.results[1]!,/UTC/);
    t.fake.setResponses([t.step()]);
    assert.equal((await (await reopened.submit({type:"input",content:"again"},ctx)).wait(ctx)).status,"done");
    assert.ok(t.deadlines[3]!>first!.deadline);
  } finally { await t.close(); }
});

test("new input interrupts a durable wait without a new deadline", async () => {
  const t=await fixture();
  try {
    t.fake.setResponses([t.step("sleep",60000), t.step()]);
    const sub=await t.conversation.submit({type:"input",content:"wait"},ctx);
    await t.waitSleep();
    await t.conversation.submit({type:"input",content:"wake",whenBusy:"steer"},ctx);
    const result=await sub.wait(ctx);
    assert.equal(result.status,"done");
    assert.equal(t.deadlines.length,2);
    assert.equal(t.deadlines[1],t.deadlines[0]);
    assert.deepEqual(t.errors,[]);
  } finally { await t.close(); }
});

test("Stop cancels a parked clock, with no extra request", async () => {
  const t=await fixture();
  try {
    t.fake.setResponses([t.step("sleep",60000)]);
    const sub=await t.conversation.submit({type:"input",content:"wait"},ctx);
    await t.waitSleep();
    await t.conversation.abort(ctx);
    assert.equal((await sub.wait(ctx)).status,"unanswered");
    assert.equal(await t.active(), 0);
    const end = (await t.state())!.deadline;
    assert.equal(t.fake.state.callCount,1);
    const idle = await t.reopen();
    assert.equal(await t.active(), 0);
    assert.equal((await t.state())!.deadline, end);
    assert.equal(t.fake.state.callCount,1);
    t.fake.setResponses([t.step()]);
    const continued = await (await idle.submit({ type: "continue" }, ctx)).wait(ctx);
    assert.equal(continued.status, "done");
    assert.equal(t.fake.state.callCount, 2);
    assert.equal((await t.state())!.deadline, end);
    assert.deepEqual(t.errors,[]);
  } finally { await t.close(); }
});

test("losing the subscription cancels generation instead of sending the original payload", async () => {
  const t=await fixture();
  try {
    t.logout();
    t.fake.setResponses([t.step()]);
    const sub=await t.conversation.submit({type:"input",content:"test"},ctx);
    assert.equal((await sub.wait(ctx)).status,"unanswered");
    assert.deepEqual(t.deadlines,[]);
    assert.equal(t.fake.state.callCount,0);
    assert.match((await t.state())!.issue,/ChatGPT/);
    assert.deepEqual(t.errors,[]);
  } finally { await t.close(); }
});

test("an ineligible endpoint or missing clock aborts before even starting the adapter", async () => {
  for (const setup of [{ baseUrl: "https://example.invalid" }, { missingClock: true }]) {
    const t = await fixture(setup);
    try {
      t.fake.setResponses([t.step()]);
      const sub = await t.conversation.submit({ type: "input", content: "test" }, ctx);
      assert.equal((await sub.wait(ctx)).status, "unanswered");
      assert.equal(t.fake.state.callCount, 0);
      assert.match((await t.state())!.issue, /endpoint|clock/);
      assert.deepEqual(t.errors, []);
    } finally { await t.close(); }
  }
});

test("a parked turn rejects changes; recovery after logout or at the cutoff cannot dispatch", async () => {
  for (const loss of ["logout", "cutoff"]) {
    let now = Date.UTC(2026, 11, 22);
    const t = await fixture({ now: () => now });
    try {
      t.fake.setResponses([t.step("sleep", 60000), t.step()]);
      await t.conversation.submit({ type: "input", content: "wait" }, ctx);
      await t.waitSleep();
      const before = await t.state();
      assert.equal(await t.active(), before!.deadline);
      assert.equal(before!.deadline, now + WINDOW_MS);
      await assert.rejects(t.disable(), /Stop the current turn/);
      if (loss === "logout") { t.logout(); now += 60000; }
      else now += WINDOW_MS;
      const restored = await t.reopen();
      await restored.waitForIdle(ctx);
      const after = await t.state();
      assert.equal(after!.deadline, before!.deadline);
      assert.match(after!.issue, loss === "logout" ? /ChatGPT/ : /deadline reached/);
      assert.equal(await t.active(), 0);
      assert.equal(t.fake.state.callCount, 1);
      assert.deepEqual(t.errors, []);
      await t.disable();
      assert.equal((await t.state())!.provider, "");
    } finally { await t.close(); }
  }
});

test("v1 state upgrades without extending a cutoff or carrying a stale busy flag", async () => {
  const storage = new KeptStorage();
  const options = { registry: createRegistry(), models: createModels() };
  const v1 = defineDoc({
    kind: ModeDoc.definition.kind, scope: "session", version: 1,
    initial: () => ({ provider: "signed-in", conversation: 1, first: 7, deadline: 1234, issue: "", running: true }),
    checkpointWhen: () => true,
  });
  const old = await Harness.open(storage, options, ctx);
  try {
    await old.commit(async tx => { await tx.doc(v1); }, ctx);
  } finally { await old.close(ctx); }
  const current = await Harness.open(storage, options, ctx);
  try {
    const mode = await current.snapshot(ModeDoc, ctx);
    assert.deepEqual(mode, { provider: "signed-in", conversation: 1, first: 7, deadline: 1234, issue: "" });
    assert.equal(activeDeadline(mode!, undefined), 0);
    await current.commit(async tx => { (await tx.doc(ModeDoc)).issue = "refused"; }, ctx);
  } finally { await current.close(ctx); }
  const reopened = await Harness.open(storage, options, ctx);
  try {
    const mode = await reopened.snapshot(ModeDoc, ctx);
    assert.deepEqual(mode, { provider: "signed-in", conversation: 1, first: 7, deadline: 1234, issue: "refused" });
  } finally { await reopened.close(ctx); }
});
