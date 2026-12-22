// End to end, using Pi Roam's own test server, worker, CLI-independent plugin and Chromium.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { CredentialSignIn, flowOf } from "@earendil-works/pi-roam/v1/auth";
import { builtInKindOf } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, builtInPlugin, DESKTOP, openPage, owner } from "@earendil-works/pi-roam/v1/testing";

const root = fileURLToPath(new URL("../../", import.meta.url));

async function fixture(directory) {
  const providers = join(directory, "providers");
  await cp(builtInPlugin("providers"), providers, { recursive: true });
  await cp(new URL("offline.mjs", import.meta.url), join(providers, "offline.mjs"));
  for (const name of ["worker.ts", "server.ts"]) {
    const file = join(providers, name);
    const code = await readFile(file, "utf8");
    assert.equal(code.split("return provider;").length, 2, "Check Pi's provider loader before running offline");
    await writeFile(file, 'import { offline } from "./offline.mjs";\n' +
      code.replace("return provider;", 'return providerType === "openai" ? offline(provider) : provider;'));
  }
  return providers;
}

async function session(page) {
  const principal = page.as;
  const by = { kind: "person", person: principal.person };
  const Kind = builtInKindOf("openai");
  const attempt = await page.server.host.root(async call => {
    const auth = await call.get(CredentialSignIn, {});
    const id = await auth.start({ flow: flowOf(Kind), method: "oauth" }, call);
    const done = await until(auth.attempt, a => a?.attempt === id && a.status !== "working", call);
    assert.equal(done.status, "done");
    return id;
  }, ctx, { principal });
  return page.server.host.root(async call => {
    const things = await call.get(Things, {});
    const workspace = await things.pi({}, call);
    const { thing: provider } = await makeThing(things, Kind, {
      workspace, name: "Offline OpenAI", by, input: { attempt },
    }, call);
    const model = { provider, model: "gpt-6.3-astra", thinking: "low" };
    const made = await makeWorkspace(things, SessionWorkspace, {
      workspace, name: "Clock test", by, input: { model, location: null },
    }, call);
    return `/w/${workspace}/${made.workspace}?app=pi.coding.app`;
  }, ctx);
}

test("composer: activate, ask, reload, stop a clock wait, disable and send normally", {
  skip: BROWSER_SKIP, timeout: 45000,
}, async () => {
  const temp = await mkdtemp(join(tmpdir(), "pi-roam-clock-"));
  let page;
  try {
    const providers = await fixture(temp);
    page = await openPage({
      plugins: [root], leaveOut: ["providers"], shipped: [providers], as: owner,
      viewport: DESKTOP, idleMs: 60000,
    }, ctx);
    const b = page.browser;
    const toggle = "[data-composer-below] button[aria-pressed]";
    const text = value => b.wait(`document.body.innerText.includes(${JSON.stringify(value)})`);
    const send = async prompt => { await b.type("[data-message]", prompt); await b.click("[data-composer-send]"); };
    await page.open(await session(page));
    await b.settled(toggle);
    assert.equal(await b.text(toggle), "Persistent");
    await b.click(toggle);
    await text("uses ChatGPT quota");
    await send("Check the time");
    await text("Clock verified");
    await b.reload();
    await text("Persistent · On");
    await send("Wait for my signal");
    await text("Until ");
    await text("sleep");
    const label = await b.text("[data-composer-below]");
    assert.match(label, /Until \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC/);
    assert.equal(await b.evaluate(`document.querySelector('${toggle}').disabled`), true);
    if (process.env.PI_ROAM_SHOTS) await b.screenshot(join(process.env.PI_ROAM_SHOTS, "persistent-active.png"));
    await b.reload();
    await text("Until ");
    assert.equal(await b.text("[data-composer-below]"), label);
    await text("sleep");
    await b.click("[data-composer-stop]");
    await text("uses ChatGPT quota");
    await b.click(toggle);
    await b.wait(`document.querySelector('${toggle}')?.getAttribute('aria-pressed') === 'false'`);
    await send("Back to normal");
    await text("Ordinary turn verified");
    if (process.env.PI_ROAM_SHOTS) await b.screenshot(join(process.env.PI_ROAM_SHOTS, "persistent-off.png"));
    await b.leave();
    assert.deepEqual(b.errors, []);
    assert.deepEqual(page.server.pageErrors, []);
    assert.deepEqual(page.server.errors, []);
  } finally {
    await page?.close(ctx);
    await rm(temp, { recursive: true, force: true });
  }
});
