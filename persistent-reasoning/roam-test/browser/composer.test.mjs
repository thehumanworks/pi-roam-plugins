// End to end, using Pi Roam's own test server, worker, CLI-independent plugin and Chromium.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { CredentialSignIn, flowOf } from "@earendil-works/pi-roam/v1/auth";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { builtInKindOf } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, builtInPlugin, DESKTOP, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";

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

async function setup(page, projectFolder) {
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
    const model = { provider, model: "gpt-6.3-astra", thinking: projectFolder ? "xhigh" : "low" };
    if (projectFolder) {
      const project = await makeWorkspace(things, Project, {
        workspace, name: "Clock project", by, input: { model, folder: projectFolder },
      }, call);
      return `/w/${workspace}/${project.workspace}?app=pi.coding.app`;
    }
    const made = await makeWorkspace(things, SessionWorkspace, {
      workspace, name: "Clock test", by, input: { model, location: null },
    }, call);
    return `/w/${workspace}/${made.workspace}?app=pi.coding.app`;
  }, ctx);
}

const toggle = "[data-composer-below] button[aria-pressed]";
const options = { skip: BROWSER_SKIP, timeout: 45000 };

async function withPage(viewport, check) {
  const temp = await mkdtemp(join(tmpdir(), "pi-roam-clock-"));
  let page;
  try {
    const providers = await fixture(temp);
    page = await openPage({
      plugins: [root], leaveOut: ["providers"], shipped: [providers], as: owner, viewport, idleMs: 60000,
    }, ctx);
    await check(page, page.browser, temp);
    await page.browser.leave();
    assert.deepEqual(page.browser.errors, []);
    assert.deepEqual(page.server.pageErrors, []);
    assert.deepEqual(page.server.errors, []);
  } finally {
    await page?.close(ctx);
    await rm(temp, { recursive: true, force: true });
  }
}

test("composer: activate, ask, reload, stop a clock wait, disable and send normally", options, () =>
  withPage(DESKTOP, async (page, b) => {
    const text = value => b.wait(`document.body.innerText.includes(${JSON.stringify(value)})`);
    const send = async prompt => { await b.type("[data-message]", prompt); await b.click("[data-composer-send]"); };
    await page.open(await setup(page));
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
  }));

test("phone: start a project session with Persistent on the very first request", options, () =>
  withPage(PHONE, async (page, b, temp) => {
    const start = `[data-coding-start-composer] ${toggle}`;
    const url = await setup(page, temp);
    await page.open(url);
    await b.settled(start);
    assert.equal(await b.evaluate(`document.querySelector('${start}').checkVisibility({visibilityProperty:true, opacityProperty:true})`), true);
    assert.equal(await b.text(start), "Persistent");
    assert.ok((await b.box(start)).height >= 44);
    if (process.env.PI_ROAM_SHOTS) await b.screenshot(join(process.env.PI_ROAM_SHOTS, "persistent-start.png"));

    // The actual picker, not just the project default, determines eligibility.
    const choose = async model => {
      await b.click("[data-providers-model-trigger]");
      await b.click(`[data-providers-model="${model}"]`);
    };
    await choose("gpt-6.2-sol");
    await b.wait(`!document.querySelector('${start}')`);
    await choose("gpt-6.3-astra");
    await b.type("[data-message]", "Check the time");
    await b.click(start);
    await b.wait(`document.querySelector('${start}')?.getAttribute('aria-pressed') === 'true'`);
    if (process.env.PI_ROAM_SHOTS) await b.screenshot(join(process.env.PI_ROAM_SHOTS, "persistent-start-on.png"));
    // A file dropped on the start screen stays with the original handover.
    await b.evaluate(`(() => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['time'], 'clock-note.txt', { type: 'text/plain' }));
      document.querySelector('[data-coding-start-composer]').dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    })()`);
    await b.wait(`document.body.innerText.includes('clock-note.txt')`);
    await b.click("[data-composer-send]");
    await b.wait(`document.body.innerText.includes('Clock verified')`);
    assert.equal(await b.text(toggle), "Persistent · On");
    assert.match(await b.text("body"), /Check the time/);
    assert.match(await b.text("body"), /clock-note\.txt/);

    // Back in the same page: a subsequent session must start off, even on Astra.
    await b.back();
    await b.settled(start);
    assert.equal(await b.text(start), "Persistent");
    await b.click(start);
    await b.click(start);
    await b.type("[data-message]", "Send normally");
    await b.click("[data-composer-send]");
    await b.wait(`document.body.innerText.includes('Ordinary turn verified')`);
    assert.equal(await b.text(toggle), "Persistent");
  }));
