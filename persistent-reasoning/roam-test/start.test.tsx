import assert from "node:assert/strict";
import { test } from "node:test";
import { allow, BACKGROUND_CONTEXT as ctx, constant, invalid } from "@earendil-works/pi-roam/v1";
import {
  builtInKindOf, DEFAULT_PROMPT_CACHE, type ModelProviderInfo, NO_CONFIG, type ProviderTypeId,
} from "@earendil-works/pi-roam/v1/providers";
import { ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { ModelPicker } from "@earendil-works/pi-roam/v1/web/providers";
import { Composer, type ComposerHandle, TranscriptColumn } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { createRef } from "react";
import { ASTRA } from "../core/astra.ts";
import { Control } from "../own.ts";
import web from "../web.tsx";

// Exercise the registered parts even on machines where Chromium is not enabled.
test("start: login changes block the send, and a worker refusal restores the draft", async () => {
  const workspace = ids.workspace("project");
  const session = ids.session("new");
  const kind = builtInKindOf("openai")!;
  const provider = ids.thing("openai", kind);
  const model = ids.model(ASTRA);
  const info = standInValue<ModelProviderInfo>({
    providerType: "openai" as ProviderTypeId, providerName: "OpenAI", method: "oauth",
    status: "signedIn", catalog: { kind: "listed" },
  });
  const models = [{ provider, name: "Account", providerName: "OpenAI", models: [{
    model, reasoning: true, name: "Astra", contextWindow: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }] }];
  const unused = async (): Promise<never> => { throw Error("unexpected provider call"); };
  const calls: unknown[] = [];
  const page = await pageStandIns({
    tree: { workspace, kind: ids.kind("pi.things.pi"), name: "Root",
      things: [{ thing: provider, kind: kind.name, name: "Account", ticks: ["read"] }] },
    serve: [
      standIn(kind, ({ self }) => ({
        info: info.watch(self), models: constant({ rows: [], moreAfter: false }), modelsRefreshedAt: constant({ kind: "none" }),
        config: () => constant({ connection: {}, headers: [], models: [], modelOverrides: {}, problems: [], revision: NO_CONFIG }),
        source: constant({ kind: "stored" }), problem: constant(null), promptCache: constant(DEFAULT_PROMPT_CACHE),
        authorize: unused, refreshModels: unused, signInAgain: unused, setPromptCache: unused, model: unused,
        setConnection: unused, setHeader: unused, setModel: unused, setOverride: unused, replaceConfig: unused, signInAt: unused,
      })),
      { session, serve: host => host.serve(Control, params => ({
        status: () => constant({ conversation: 1, eligible: false, enabled: false, deadline: 0, issue: "" }),
        set: async args => {
          calls.push([params, args]);
          throw invalid("args", "Provider changed");
        },
      }), { admit: () => constant(allow({ granted: ["configure" as const] })) }) },
    ],
    builtIns: ["things", "transcript", "mentions", "preferences"],
    facets: [{ name: "nothumanwork.persistent", facet: web }], viewport: PHONE,
  }, ctx);
  try {
    const handle = createRef<ComposerHandle>();
    const picker = <ModelPicker models={models} value={{ provider, model, thinking: "xhigh" }}/>;
    page.render(<TranscriptColumn><div>
      <Composer draft="start/project" where={{ workspace }} slots={["below"]} ref={handle} footer={picker}
        send={async (parts, _how, _ctx, handOver) => { calls.push(parts); handOver!(session); }}/>
    </div></TranscriptColumn>);
    const toggle = await page.screen.findByRole("button", { name: "Persistent" });
    await page.user.click(toggle);
    handle.current!.fill("First prompt");
    info.set({ ...info.value, method: "api_key" });
    await page.screen.findByText(/original ChatGPT/);
    const send = await page.screen.findByRole("button", { name: "Send" });
    await page.user.click(send);
    await waitFor(() => assert.equal(page.screen.getByRole("textbox").textContent, "First prompt"));
    assert.deepEqual(calls, []);
    info.set({ ...info.value, method: "oauth" });
    await page.screen.findByText(/uses ChatGPT quota/);
    await page.user.click(send);
    await waitFor(() => assert.equal(calls.length, 2));
    await waitFor(() => assert.equal(page.screen.getByRole("textbox").textContent, "First prompt"));
    assert.deepEqual(calls, [["First prompt"], [{ session, conversation: "1" }, { enabled: true, provider }]]);
    await page.user.click(toggle);
    info.set({ ...info.value, method: "api_key" });
    await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Persistent" }) === null));
    assert.deepEqual(page.errors, []);
  } finally { await page.close(ctx); }
});
