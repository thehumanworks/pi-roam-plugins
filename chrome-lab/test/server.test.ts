import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
	BROWSER_SKIP,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	person,
	refused,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { LabApp } from "../contract.ts";
import { available } from "../lease.ts";
import { Agent, Screen } from "../own.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const plugins = [root, TEST_MODEL_PROVIDER];

async function ask(h: TestHarness, edit = false) {
	const code = `const T="nothumanwork__chromelab__tools__";
		const read=()=>tools[T+"read"]({});
		const page=await read();
		if(!${edit} || page.kind!=="page")return page;
		const field=page.controls.find(c=>c.role==="textbox");
		const save=page.controls.find(c=>c.label==="Save note");
		const fill=await tools[T+"fill"]({ref:field.ref,text:"Sample from Pi"});
		const click=await tools[T+"click"]({ref:save.ref});
		return {fill,click,page:await read()};`;
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await h.ask("Test only the Chrome Lab sample note.", context)).status, "done");
	const result = h.results().at(-1)!;
	assert.equal(result.isError, false, result.text);
	return result.text;
}

test("Pi: only owners see the desktop; only workers call the demo, without access by default", async () => {
	const server = await testServer({ plugins }, context);
	try {
		const client = await server.client(await owner(server, context), context);
		const visitor = await server.client(await person(server, { name: "Visitor" }, context), context);
		const worker = await testHarness(server, { plugins: [root] }, context);
		try {
			const scope = worker.session;
			await visitor.root(async (ctx) => {
				await refused(ctx.get(Screen, { scope }));
				await refused(ctx.get(Screen, { scope: "" }));
				await refused(ctx.get(Agent, {}));
			}, context);
			await worker.host.root(async (ctx) => {
				await refused(ctx.get(Screen, { scope }));
				await refused(ctx.get(Screen, { scope: "" }));
			}, context);
			await client.root(async (ctx) => {
				await refused(ctx.get(Agent, {}));
				const screen = await ctx.get(Screen, { scope });
				assert.deepEqual(screen.status.value, available);
				await refused(screen.decide({ viewer: "none", offer: "none", allow: true }, ctx), "invalid");
				assert.match(await ask(worker), /"kind":"manual"/);
				assert.deepEqual(screen.status.value, available);
			}, context);
			assert.deepEqual(worker.errors, []);
		} finally {
			await worker.close(context);
		}
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});

test("Pi app loads without opening the VM or requesting desktop access", { skip: BROWSER_SKIP }, async () => {
	const page = await openPage({ plugins: [root], as: owner, viewport: DESKTOP }, context);
	const b = page.browser;
	try {
		await page.open(`/?app=${LabApp}`);
		await b.settled("[data-connect]");
		assert.match(await b.text("[data-lab]"), /Test profile only/);
		assert.equal(await b.evaluate('document.querySelector("[data-display]")===null'), true);
		assert.equal(await b.evaluate('document.querySelector("[data-popup]")===null'), true);
		await b.leave();
		assert.deepEqual(b.errors, []);
		assert.deepEqual(page.server.pageErrors, []);
		assert.deepEqual(page.server.errors, []);
	} finally {
		await page.close(context);
	}
});

// This test is opt-in even when Chromium is available: it uses the disposable guest
// and changes the sample note. Start on the guest's fresh demo with Share with Pi loaded.
const vmSkip = BROWSER_SKIP || (process.env.PI_CHROME_LAB_VM !== "1" && "Requires a dedicated, running Chrome Lab VM");
test(
	"Pi + VM: owner viewer, real extension, two sessions, phone, disconnect and sign-out",
	{ skip: vmSkip, timeout: 65000 },
	async () => {
		const page = await openPage({ plugins, as: owner, viewport: DESKTOP, idleMs: 90000 }, context);
		const { browser: b, server } = page;
		const shot = async (name: string) => {
			if (process.env.PI_ROAM_SHOTS) await b.screenshot(join(process.env.PI_ROAM_SHOTS, `${name}.png`));
		};
		const canvas = "[data-display] canvas";
		const connect = async () => {
			await b.wait(`document.querySelector('[data-connect]:enabled')`);
			await b.click("[data-connect]");
			await b.wait(`document.querySelector('[data-lab="live"]')`);
			await b.wait(`(()=>{const el=document.querySelector('${canvas}'),box=el?.closest('[data-display]');
			if(!el||!box||box.clientWidth<=0||box.clientHeight<=0)return false;
			const r=el.getBoundingClientRect();
			return el.width===Math.max(540,box.clientWidth)&&r.width<=box.clientWidth+1&&r.height<=box.clientHeight+1&&r.height>box.clientHeight-2;})()`);
			await wait(350);
		};
		const leave = async () => {
			await b.click("[data-disconnect]");
			await b.wait(`document.querySelector('[data-connect]:enabled')`);
			assert.equal(await b.evaluate(`document.querySelector('${canvas}')===null`), true);
		};
		const focus = () => b.evaluate(`document.querySelector('${canvas}').focus()`);
		const offer = async (phone = false) => {
			await b.click("[data-popup]");
			await wait(850);
			await shot(phone ? "vm-phone-popup" : "vm-popup");
			// Only the test viewer, never a worker, can press the owner's purple button.
			// Check its colour and location before clicking in the scaled canvas.
			const point = await b.evaluate<{ x: number; y: number } | null>(`(()=>{
				const c=document.querySelector('${canvas}'),r=c.getBoundingClientRect();
				const pixels=c.getContext('2d').getImageData(130,282,240,1).data;
				let purple=0;
				for(let i=0;i<pixels.length;i+=4) if(pixels[i]<110 && pixels[i+1]<100 && pixels[i+2]>145) purple++;
				if(purple<140||c.width!==540)return null;
				return {x:r.x+r.width*245/c.width,y:r.y+r.height*282/c.height};
			})()`);
			assert.ok(point, "The local Share with Pi button must be visible");
			if (phone) {
				await b.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
				await b.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
			} else {
				for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
					await b.call("Input.dispatchMouseEvent", {
						type,
						...point,
						button: "left",
						buttons: type === "mousePressed" ? 1 : 0,
						clickCount: 1,
					});
				}
			}
			await wait(920);
			await shot(phone ? "vm-phone-pending" : "vm-pending");
			assert.match(await b.text("[data-lab]"), /Allow for 30 min/);
		};
		const bots: TestHarness[] = [];
		try {
			const selected = await testHarness(server, { plugins: [root] }, context);
			bots.push(selected);
			const other = await testHarness(server, { plugins: [root] }, context);
			bots.push(other);
			const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
			const pane = `/w/${pi}/${selected.session}/-/~side/nothumanwork.chromelab.pane?app=pi.coding.app`;
			const observer = await server.client(page.as, context);
			await page.open(`/?app=${LabApp}`);
			await connect();
			await shot("vm-app");
			assert.equal(await b.evaluate('document.querySelector("[data-popup]")===null'), true);
			await observer.root(async (ctx) => {
				const second = await ctx.get(Screen, { scope: other.session });
				await until(second.status, (s) => s.occupied, within("busy desktop", ctx));
				await refused(second.attach({}, ctx), "invalid");
			}, context);
			await leave();
			await page.open(pane);
			await connect();
			assert.match(await ask(selected), /"kind":"manual"/);
			await offer();
			assert.match(await ask(selected), /"kind":"manual"/);
			await b.click("[data-allow]");
			await b.settled("[data-revoke]");
			await focus();
			await b.escape();
			await wait(800);
			assert.match(await ask(other), /"kind":"manual"/);
			const edited = await ask(selected, true);
			assert.match(edited, /"fill":\{"kind":"done"\}/);
			assert.match(edited, /"click":\{"kind":"done"\}/);
			assert.match(edited, /Sample from Pi/);
			await shot("vm-granted");
			await b.click("[data-revoke]");
			await b.settled("[data-popup]");
			assert.match(await ask(selected), /"kind":"manual"/);
			await leave();
			await b.size(PHONE);
			await page.open(pane);
			await connect();
			await shot("vm-phone");
			await b.click('[aria-label="Actual size"]');
			await b.wait(`document.querySelector('${canvas}').width===${PHONE.width}`);
			await b.click('[aria-label="Fit to pane"]');
			await b.wait(`document.querySelector('${canvas}').width===540`);
			await offer(true);
			await b.click("[data-allow]");
			await b.settled("[data-revoke]");
			await focus();
			await b.escape();
			await wait(650);
			assert.match(await ask(selected), /Sample from Pi/);
			await leave();
			assert.match(await ask(selected), /"kind":"manual"/);
			await connect();
			assert.match(await ask(selected), /"kind":"manual"/);
			assert.deepEqual(b.errors, []);
			assert.deepEqual(server.pageErrors, []);
			// Only this temporary Pi's test person. The observer uses the test authenticator,
			// while the viewer uses a genuine sign-in from this temporary server's sign-in plugin.
			await observer.root(async (ctx) => {
				const screen = await ctx.get(Screen, { scope: selected.session });
				await until(screen.status, (s) => s.occupied, within("reconnected desktop", ctx));
				await server.host.root(
					async (root) => (await root.get(SignIns, {})).revokeOf({ persons: [page.as.person] }, root),
					context,
				);
				await until(screen.status, (s) => !s.occupied, within("sign-out releases desktop", ctx));
			}, context);
			assert.deepEqual(server.errors, []);
			for (const bot of bots) assert.deepEqual(bot.errors, []);
		} finally {
			for (const bot of bots) await bot.close(context);
			await page.close(context);
		}
	},
);
