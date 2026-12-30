import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	callAnswer,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { BrowserApp, BrowserShortcut } from "../contract.ts";
import { fixture } from "./fixture.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

test("New thing… lists Browser and opens it without a site or a grant", { skip: BROWSER_SKIP }, async () => {
	const page = await openPage({ plugins: [ROOT], as: owner, viewport: DESKTOP }, context);
	const b = page.browser;
	try {
		await page.open("/?app=pi.coding.app");
		await b.click("[data-coding-new-more]");
		await b.click('[data-coding-new-entry="any"]');
		await b.settled("[data-things-make-choices]");
		const row = `[data-things-make="${BrowserShortcut.name}"]`;
		assert.match(await b.text(row), /^Browser/);
		if (process.env.PI_ROAM_SHOTS) await b.screenshot(join(process.env.PI_ROAM_SHOTS, "new-thing.png"));
		await b.click(row);
		await b.settled("[data-browser-address]");
		assert.match(await b.text("[data-browser-profile]"), /New tab/);
		assert.doesNotMatch(await b.text("[data-browser-profile]"), /Share site|Shared until/);
		await b.leave();
		assert.deepEqual(b.errors, []);
		assert.deepEqual(page.server.pageErrors, []);
	} finally {
		await page.close(context);
	}
});

test(
	"Phone: sharp frames, live drags, a single tap, and scrolling past the zoomed canvas",
	{ skip: BROWSER_SKIP },
	async () => {
		process.env.PI_BROWSER_CHROME = process.env.CHROMIUM_BIN;
		const page = await openPage({ plugins: [ROOT], as: owner, viewport: PHONE }, context);
		const b = page.browser;
		const site = await fixture();
		try {
			await b.call("Emulation.setDeviceMetricsOverride", {
				width: PHONE.width,
				height: PHONE.height,
				mobile: true,
				deviceScaleFactor: 2,
			});
			await b.call("Emulation.setEmulatedMedia", {
				features: [{ name: "prefers-reduced-motion", value: "reduce" }],
			});
			await page.open(`/?app=${BrowserApp}`);
			await b.settled("[data-browser-address]");
			await b.type("[data-browser-address]", `${site.origin}/scroll`);
			await b.enter();
			const canvas = "canvas[data-browser-page=ready]";
			const title = (name: string) => b.wait(`document.querySelector('[data-current] button[title="${name}"]')`);
			await title("Top");
			await b.settled(canvas);
			const box = await b.box(canvas);
			const x = box.x + box.width / 2;
			const y = box.y + box.height / 2;
			const pixels = await b.evaluate(
				`(()=>{const c=document.querySelector('${canvas}'); return [c.width,c.height]})()`,
			);
			assert.deepEqual(pixels, [box.width * 2, box.height * 2]);
			const finger = (type: string, at?: number) =>
				b.call("Input.dispatchTouchEvent", { type, touchPoints: at === undefined ? [] : [{ x, y: at }] });
			// Start over a button. The page must move before lift, and a swipe must not press it.
			await finger("touchStart", y);
			await finger("touchMove", y - 120);
			await title("Scrolled");
			await finger("touchEnd");
			await b.swipe(x, y - 150, x, y + 150);
			await title("Top");
			await finger("touchStart", y);
			await finger("touchEnd");
			await title("Tap 1");
			await b.click('button[aria-label="Zoom in"]');
			await b.wait(`document.querySelector('${canvas}').clientWidth > ${box.width}`);
			await b.swipe(x, y + 210, x, y - 210);
			await title("Scrolled");
			await b.click('button[aria-label="Fit to pane"]');
			await b.call("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: -600 });
			await title("Top");
			await finger("touchStart", y);
			await finger("touchCancel");
			await b.click(canvas);
			await title("Tap 2");
			await b.leave();
			assert.deepEqual(b.errors, []);
			assert.deepEqual(page.server.pageErrors, []);
		} finally {
			site.close();
			await page.close(context);
		}
	},
);

test(
	"Pi app and phone session pane: saved profile picker, live page, share and revoke",
	{ skip: BROWSER_SKIP, timeout: 45000 },
	async () => {
		process.env.PI_BROWSER_CHROME = process.env.CHROMIUM_BIN;
		const page = await openPage(
			{ plugins: [ROOT, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP, idleMs: 60000 },
			context,
		);
		const site = await fixture();
		const b = page.browser;
		const shot = async (name: string) => {
			if (process.env.PI_ROAM_SHOTS) await b.screenshot(join(process.env.PI_ROAM_SHOTS, name));
		};
		const root = "[data-browser-profile]";
		const fits = () =>
			b.wait(
				`(()=>{ const c=document.querySelector('${root} canvas[data-browser-page=ready]'); return c && c.width===c.parentElement.clientWidth && c.height===c.parentElement.clientHeight && c.width>150; })()`,
			);
		const press = async (text: string) => {
			const button = `[...document.querySelectorAll("${root} button")].find(el=>el.innerText.trim()===${JSON.stringify(text)}&&!el.disabled)`;
			await b.wait(`${button}!==undefined`);
			await b.evaluate(`${button}.click()`);
		};
		const profile = async (value: string) => {
			await b.evaluate(
				`(()=>{const select=document.querySelector('${root} select');select.value=${JSON.stringify(value)};select.dispatchEvent(new Event('change',{bubbles:true}));})()`,
			);
		};
		try {
			await page.open(`/?app=${BrowserApp}`);
			await b.settled("[data-browser-address]");
			assert.doesNotMatch(await b.text(root), /1Password|Chrome Web Store|Close profile/);
			assert.match(await b.text(root), /save or fill a login/);
			await shot("app.png");
			await profile("+new");
			await b.type('[aria-label="Profile name"]', "Second");
			await press("Create profile");
			await b.wait(`document.querySelector('[data-browser-profile="Second"]')`);
			await profile("Default");
			await b.wait(`document.querySelector('[data-browser-profile="Default"]')`);
			await b.type("[data-browser-address]", `${site.origin}/signin`);
			await b.enter();
			await b.wait(`document.querySelector('${root} button[title="Sign in"]')`);
			await fits();
			await b.click(`${root} button[aria-label="Login vault"]`);
			await b.settled('[data-browser-vault] input[type="password"]');
			await shot("vault.png");
			await b.type('[data-browser-vault] input[type="text"]', "demo@example.test");
			await b.type('[data-browser-vault] input[type="password"]', "sample-for-login-test");
			await press("Save login");
			await b.wait(`document.querySelector('[data-browser-vault]')?.innerText.includes('Login saved')`);
			assert.doesNotMatch(await b.text(root), /demo@example.test|sample-for-login-test/);
			await shot("saved.png");
			await press("Fill login");
			await b.wait(`document.querySelector('${root} button[title="Ready to submit"]')`);
			await fits();
			await b.click(`${root} button[aria-label="Login vault"]`);
			await press("Forget login");
			await b.wait(`document.querySelector('[data-browser-vault]')?.innerText.includes('Remove this login')`);
			await press("Forget login");
			await b.settled('[data-browser-vault] input[type="password"]');
			await press("Done");
			await b.click(`${root} [data-current] [aria-label="Close tab"]`);
			await b.wait(`!document.querySelector('${root} button[title="Ready to submit"]')`);
			await b.click(`${root} button[aria-label="New tab"]`);
			await b.wait(
				`document.querySelector('${root} [data-current]')?.innerText.includes("New tab") && document.querySelector('[data-browser-address]')?.value==="" && !document.querySelector('${root} [aria-label="Go"]').disabled`,
			);
			await b.type("[data-browser-address]", site.origin);
			await b.enter();
			await b.wait(`document.querySelector('${root} canvas[data-browser-page=ready]')?.width > 100`);
			await fits();
			await shot("page.png");
			const { server, as } = page;
			const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
			const provider = await testModelProvider(
				server,
				{
					workspace: pi,
					by: as,
					script: [
						callAnswer("codemode", {
							code: `return await tools.nothumanwork__browser__tools__open({url:"${site.origin}/next"});`,
						}),
						"Review the page.",
					],
				},
				context,
			);
			const { workspace } = await server.host.root(
				async (ctx) =>
					makeWorkspace(
						await ctx.get(Things, {}),
						SessionWorkspace,
						{
							workspace: pi,
							name: "Browser demo",
							by: { kind: "person", person: as.person },
							input: { location: null, model: { provider, model: ids.model("faux-1"), thinking: "off" } },
						},
						ctx,
					),
				context,
			);
			await page.open(`/w/${pi}/${workspace}?app=pi.coding.app`);
			await b.settled("[data-message]");
			await b.type("[data-message]", "Please open the next page.");
			await b.click("[data-composer-send]");
			await b.wait(`document.querySelector('${root}')?.innerText.includes("Open in Default")`);
			await shot("proposal.png");
			await press("Open in Default");
			await b.wait(`document.querySelector('${root} button[title="Next"]')`);
			assert.match(await b.text(root), /Agent access off/);
			await b.click(`${root} [data-current] [aria-label="Close tab"]`);
			await b.wait(`!document.querySelector('${root} button[title="Next"]')`);
			await b.size(PHONE);
			await page.open(`/w/${pi}/${workspace}/-/~side/nothumanwork.browser.pane?app=pi.coding.app`);
			await b.settled("[data-browser-address]");
			await b.wait(`document.querySelector('${root} button[title="Local fixture"]')`);
			await shot("pane.png");
			assert.ok(
				await b.evaluate(
					`document.querySelector('${root}').scrollWidth<=document.querySelector('${root}').clientWidth`,
				),
			);
			await b.click('[title="Local fixture"]');
			await b.wait(`document.querySelector('${root} canvas[data-browser-page=ready]')?.width > 100`);
			await press("Share site");
			await shot("approve.png");
			await press("Allow for 30 min");
			await b.wait(`document.querySelector('${root}').innerText.includes("Shared until")`);
			await fits();
			await shot("shared.png");
			assert.equal(
				await b.evaluate(`document.querySelector('${root} button[aria-label="Login vault"]')?.disabled`),
				true,
			);
			await press("Stop sharing");
			await b.wait(`document.querySelector('${root}').innerText.includes("Agent access off")`);
			await b.size(DESKTOP);
			await b.settled("[data-browser-address]");
			await b.wait(`document.querySelector('${root} canvas[data-browser-page=ready]')?.width > 100`);
			await fits();
			await shot("desktop-pane.png");
			assert.ok((await b.box(`${root} canvas`)).width > 70);
			await b.click(`${root} canvas`);
			await b.wait(`document.querySelector('${root} button[title="Clicked"]')`);
			await profile("+temp");
			await b.wait(`document.querySelector('[data-browser-profile="Temporary"]')`);
			await press("End temporary session");
			await b.click("[data-things-confirm-go]");
			await b.wait(`document.querySelector('[data-browser-profile="Default"]')`);
			await b.leave();
			assert.deepEqual(b.errors, []);
			assert.deepEqual(page.server.pageErrors, []);
			assert.deepEqual(page.server.errors, []);
		} finally {
			site.close();
			await page.close(context);
		}
	},
);
