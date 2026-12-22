import assert from "node:assert/strict";
import { test } from "node:test";
import { allow, BACKGROUND_CONTEXT as ctx, constant } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { waitFor } from "@testing-library/dom";
import { Control, type Status } from "../own.ts";
import web from "../web.tsx";
import { PersistentButton } from "../roam/controls.tsx";

test("a session editor can opt in, see the UTC cutoff, and turn off after a login change", async () => {
  const workspace = ids.workspace("pi");
  const session = ids.session("session");
  const state = standInValue<Status>({
    conversation:ROOT_CONVERSATION_ID,eligible:true,enabled:false,deadline:0,issue:"",
  });
  const page = await pageStandIns({
    tree:{workspace,kind:ids.kind("pi.things.pi"),name:"Root"},
    serve:[{
      session,
      serve: host=>host.serve(Control, (args,_who,_grant,self)=>({
        status:()=>state.watch(self),
        set:async ({enabled})=>{
          assert.equal(args.conversation, conversationKey(ROOT_CONVERSATION_ID));
          state.set({...state.value, enabled});
          return null;
        },
      }), {admit:()=>constant(allow({granted:["configure" as const]}))}),
    }],
    builtIns:["things","transcript","mentions","preferences"],
    facets:[{name:"nothumanwork.persistent",facet:web}],
    address:"/",
  },ctx);
  try {
    page.render(<PersistentButton where={{workspace,session,conversation:conversationKey(ROOT_CONVERSATION_ID)}}
      insert={()=>{}} focus={()=>{}} />);
    const toggle=await page.screen.findByRole("button",{name:"Persistent"});
    assert.equal(toggle.getAttribute("aria-pressed"),"false");
    await page.user.click(toggle);
    await page.screen.findByText(/uses ChatGPT quota/);
    assert.equal(toggle.getAttribute("aria-pressed"),"true");
    state.set({...state.value,deadline:Date.parse("2026-12-22T12:30:05Z")});
    await page.screen.findByText("Until 2026-12-22 12:30:05 UTC");
    assert.equal(toggle.hasAttribute("disabled"), true);
    await page.user.click(toggle);
    assert.equal(state.value.enabled, true);
    state.set({...state.value,deadline:0,eligible:false});
    await page.screen.findByText(/original ChatGPT/);
    await page.user.click(toggle);
    await waitFor(()=>assert.equal(page.screen.queryByRole("button"),null));
    assert.deepEqual(page.errors,[]);
  } finally { await page.close(ctx); }
});
