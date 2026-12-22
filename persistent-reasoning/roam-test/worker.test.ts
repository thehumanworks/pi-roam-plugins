import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { conversationKey, type ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { owner, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { Control } from "../own.ts";
import { ModeDoc, setMode } from "../roam/session.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

test("Roam: install the worker, refuse another provider, keep the normal conversation working", async () => {
  const server = await testServer({plugins:[root, TEST_MODEL_PROVIDER]}, ctx);
  try {
    const h = await testHarness(server, {plugins:[root]}, ctx);
    try {
      const principal = await owner(server, ctx);
      await h.host.root(async call => {
        const view = await call.get(Control, {session:h.session, conversation:conversationKey(ROOT_CONVERSATION_ID)});
        assert.equal(view.status!.value.enabled, false);
        assert.equal(view.status!.value.eligible, false);
        await assert.rejects(view.set!({enabled:true},call));
      }, ctx, {principal});
      h.respond([fauxAssistantMessage([fauxText("Hello")])]);
      assert.equal((await h.ask("Hello",ctx)).status,"done");
      const open = await h.harness(ctx);
      assert.equal((await open.durable.snapshot(ModeDoc, ctx))?.provider, "");
      // Simulate a prior signed-in session on stable storage. The worker must
      // expose the blocked state and let the person turn it off after recovery.
      await open.durable.waitForIdle(ctx);
      await setMode(open.durable, ROOT_CONVERSATION_ID, "previous-login", ctx);
      await h.restart(ctx);
      await h.host.root(async call => {
        const view = await call.get(Control, {session:h.session, conversation:conversationKey(ROOT_CONVERSATION_ID)});
        const status = await until(view.status!, s => s.enabled, call);
        assert.equal(status.eligible, false);
        const other = await call.get(Control, { session: h.session, conversation: "999" as ConversationKey });
        assert.equal(other.status!.value.enabled, false);
        await assert.rejects(other.set!({ enabled: false }, call));
        assert.equal(view.status!.value.enabled, true);
        const recovered = await h.harness(call);
        await recovered.ready(call);
        const conversation = await recovered.durable.root(call);
        const clocks = async () => (await conversation.agent(call)).tools
          .filter(t => ["curr_time","sleep"].includes(t.name)).map(t => t.name);
        assert.deepEqual(await clocks(), ["curr_time","sleep"]);
        await view.set!({enabled:false},call);
        await until(view.status!, s=>!s.enabled, call);
        await recovered.ready(call);
        assert.deepEqual(await clocks(), []);
      }, ctx, {principal});
      assert.deepEqual(h.errors, []);
    } finally {
      await h.close(ctx);
    }
  } finally {
    await server.close(ctx);
  }
});
