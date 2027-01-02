import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { WorkflowKind, WorkflowsApp } from "../contract.ts";
import { chain, example } from "../examples.ts";
import { recordingProvider } from "./offline.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
for (const [device, viewport] of [
	["desktop", DESKTOP],
	["phone", PHONE],
] as const) {
	it(`${device}: create, edit, save, run and share in Pi`, { skip: BROWSER_SKIP, timeout: 85000 }, async () => {
		const page = await openPage({ plugins: [root], as: owner, viewport }, context);
		const { browser: b } = page;
		const phone = device === "phone";
		const shot = async (name: string) => {
			if (process.env.WF_SHOTS) await b.screenshot(`${process.env.WF_SHOTS}/${device}-${name}.png`);
		};
		const press = async (selector: string) => {
			if (!phone) return b.click(selector);
			await b.settled(selector);
			const { x, y, width, height } = await b.box(selector);
			await b.call("Input.dispatchTouchEvent", {
				type: "touchStart",
				touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
			});
			await b.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		};
		const checkWidth = async () =>
			assert.equal(
				await b.evaluate(
					"document.documentElement.scrollWidth<=innerWidth && document.querySelector('[data-editor]').scrollWidth <= innerWidth",
				),
				true,
			);
		try {
			await page.open(`/?app=${WorkflowsApp}`);
			await b.settled("[data-new-workflow]");
			await shot("library");
			await press("[data-template=basic]");
			await b.settled("[data-create-workflow]");
			await press("[data-create-workflow]");
			await b.settled("[data-editor]");
			const input = phone ? "[data-step=input]" : "[data-workflow-node=input]";
			await b.settled(input);
			await shot("start");
			await checkWidth();
			await press(input);
			await b.settled("[data-default]");
			await shot("input");
			await b.evaluate("document.querySelector('[data-default]').select()");
			await b.call("Input.insertText", { text: "A private test message" });
			if (phone) await press("[data-done]");
			await b.settled("[data-save]:not(:disabled)");
			await press("[data-save]");
			await b.wait("document.querySelector('[data-saved]').textContent.includes('v2')");
			await press("[data-run]");
			await b.settled("[data-launch]");
			await shot("run");
			await press("[data-launch]");
			await b.settled("[data-result=result]");
			assert.equal(await b.text("[data-result=result]"), "A private test message");
			await shot("success");
			if (phone) await b.evaluate("history.back()");
			else await press("[aria-label='Close history']");
			await b.wait("!document.querySelector('[data-runs]')");
			if (phone) {
				await press("[data-mode=canvas]");
				await b.settled("[data-workflow-node=input]");
				await shot("canvas");
				await press("[data-mode=steps]");
				await press("[data-step=result]");
				await press("[aria-label='Disconnect Message']");
				await press("[data-done]");
				await press("[data-mode=canvas]");
				await b.wait("document.querySelector('.react-flow__viewport')?.style.transform.includes('scale(0.')");
				await press("[aria-label='Connect from Message']");
				await press("[aria-label='Connect to Result']");
				await b.wait("!document.querySelector('[data-issue=true]')");
				await press("[data-mode=steps]");
				await press("[data-step=result]");
				await b.settled("[data-remove-step]");
				await press("[data-remove-step]");
				await b.wait("!document.querySelector('[data-step=result]')");
				await press("[aria-label='Workflow details']");
				await press("[aria-label='Undo']");
				await b.evaluate("history.back()");
				await b.settled("[data-step=result]");
				await b.wait("!document.querySelector('[data-run]').disabled");
			}
			await press("[data-add-step]");
			await b.settled("[data-add=agent]");
			await press("[data-add=agent]");
			await b.settled("[data-prompt]");
			assert.match(await b.text("[data-prompt-sources]"), /Prompt from.*Message.*private test message/s);
			assert.equal(await b.evaluate("document.querySelector('[data-prompt]').value"), "");
			assert.equal(await b.evaluate("!!document.querySelector('[data-issue=true]')"), false);
			await shot("agent");
			if (!phone)
				await b.wait(
					`(()=>{const rect=document.querySelector("[data-workflow-node=result]").getBoundingClientRect(); return rect.right <= document.querySelector("aside").getBoundingClientRect().left;})()`,
				);
			await b.type("[data-prompt]", "Write a haiku.");
			await b.wait("document.querySelector('[data-prompt-sources]').textContent.includes('Connected inputs')");
			if (phone) await press("[data-done]");
			await b.settled("[data-save]:not(:disabled)");
			await press("[data-save]");
			await b.wait("document.querySelector('[data-saved]').textContent.includes('v3')");
			await checkWidth();
			await press("[data-share]");
			await b.settled('[role="dialog"]');
			await shot("share");
			assert.deepEqual([b.errors, b.warnings], [[], []]);
		} catch (error) {
			await shot("failure");
			console.error(b.errors, b.warnings, await b.evaluate("document.body.innerText.slice(0,500)"));
			throw error;
		} finally {
			await page.close(context);
		}
	});
}

it(
	"constructs a blank workflow, rewires it without dragging, preserves local drafts and reloads the saved graph",
	{ skip: BROWSER_SKIP, timeout: 55000 },
	async () => {
		const page = await openPage({ plugins: [root], as: owner, viewport: DESKTOP, colorScheme: "dark" }, context);
		const { browser: b } = page;
		const at = async (selector: string) => {
			await b.settled(selector);
			await b.click(selector);
		};
		try {
			await page.open(`/?app=${WorkflowsApp}`);
			await at("[data-new-workflow]");
			await at("[data-create-workflow]");
			await at("[data-add-step]");
			await at("[data-add=input]");
			await b.settled("[data-default]");
			await b.type("[data-default]", '{"parts":[false,42]}');
			await at("[data-add-step]");
			await at("[data-add=output]");
			await b.settled("[data-format]");
			await b.evaluate(
				`(()=>{const n=document.querySelector("[data-format]"); n.value="json"; n.dispatchEvent(new Event("change",{bubbles:true}));})()`,
			);
			await b.type("[data-pointer]", "/parts/0");
			await at("[aria-label='Disconnect Text input']");
			await b.wait("document.querySelector('[data-run]').disabled");
			await b.evaluate(
				`(()=>{const n=document.querySelector("[aria-label='Connect step']"); n.value="input:output"; n.dispatchEvent(new Event("change",{bubbles:true}));})()`,
			);
			await at("[data-connect]");
			await b.wait("!document.querySelector('[data-issue=true]')");
			await at("[aria-label='All workflows']");
			await b.settled("[data-workflow-row]");
			const canClose = "window.dispatchEvent(new Event('beforeunload',{cancelable:true}))";
			assert.equal(await b.evaluate(canClose), false, "leaving the editor should not remove the draft warning");
			await at("[data-workflow-row]");
			await b.wait("document.querySelector('[data-saved]')?.textContent.includes('Unsaved')");
			await b.evaluate("history.back()");
			await at("[data-workflow-row]");
			await at("[data-save]:not(:disabled)");
			await b.wait("document.querySelector('[data-saved]').textContent.includes('v2')");
			await b.wait(canClose);
			const path = await b.evaluate<string>("location.pathname+location.search");
			await page.open(path);
			await at("[data-mode=steps]");
			await b.wait("document.querySelector('[data-step=output]')?.innerText.includes('/parts/0')");
			await at("[data-mode=canvas]");
			const card = "[data-workflow-node=input]";
			await b.wait("document.querySelector('[data-workflow-node=input]')?.getBoundingClientRect().left > 400");
			await b.settled(card);
			const before = await b.box(card);
			await b.drag(card, before.x + before.width / 2, before.y - 112);
			await b.wait("document.querySelector('[data-saved]').textContent.includes('Unsaved')");
			await at("[aria-label='Undo']");
			await b.wait("!document.querySelector('[data-run]').disabled");
			await b.wait(canClose);
			await at("[aria-label='Redo']");
			await at("[data-save]:not(:disabled)");
			await b.wait("document.querySelector('[data-saved]')?.textContent.includes('v3')");
			await b.wait(canClose);
			await page.open(path);
			await b.settled(card);
			const placed = await b.box(card),
				target = await b.box("[data-workflow-node=output]");
			assert.ok(placed.y + 60 < target.y, "saved vertical offset survived reload");
			assert.ok(
				Math.abs(target.x - placed.x - 248) < 12,
				"dragging vertically must not open the inspector and shift the x position",
			);
			await at("[data-run]");
			await at("[data-launch]");
			await b.settled("[data-result=output]");
			assert.equal(await b.text("[data-result=output]"), "false");
			await b.wait(
				"document.querySelector('[data-workflow-node=output]').getBoundingClientRect().right<=document.querySelector('aside').getBoundingClientRect().left",
			);
			if (process.env.WF_SHOTS) await b.screenshot(`${process.env.WF_SHOTS}/dark-result.png`);
			assert.deepEqual([b.errors, b.warnings], [[], []]);
		} catch (error) {
			console.error(await b.evaluate("document.body.innerText.slice(0,400)"));
			throw error;
		} finally {
			await page.close(context);
		}
	},
);

it(
	"runs a saved agent template through a real worker and JSON output at 320px",
	{ skip: BROWSER_SKIP, timeout: 55000 },
	async () => {
		const page = await openPage(
			{ plugins: [root, TEST_MODEL_PROVIDER], as: owner, viewport: { ...PHONE, width: 320 } },
			context,
		);
		const { browser: b, server } = page;
		try {
			const workspace = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
			const provider = await testModelProvider(
				server,
				{ workspace, by: page.as, script: ['{"actions":["Plan release"]}'] },
				context,
			);
			const graph = example("extract");
			const agent = graph.nodes.find((node) => node.kind === "agent");
			assert.ok(agent);
			agent.model = { provider, model: ids.model("faux-1"), thinking: "off" };
			await server.host.root(
				async (ctx) =>
					makeThing(
						await ctx.get(Things, {}),
						WorkflowKind,
						{
							workspace,
							by: { kind: "person", person: page.as.person },
							name: "Agent in browser",
							input: { graph },
						},
						ctx,
					),
				context,
			);
			await page.open(`/?app=${WorkflowsApp}`);
			await b.click("[data-workflow-row]");
			await b.settled("[data-step=extract]");
			if (process.env.WF_SHOTS) await b.screenshot(`${process.env.WF_SHOTS}/small-editor.png`);
			assert.ok(await b.evaluate("document.querySelector('[data-editor]').scrollWidth <= innerWidth"));
			await b.click("[data-run]");
			await b.click("[data-launch]");
			await b.wait("document.querySelector('[data-outcome]') && !document.querySelector('[data-outcome=running]')");
			assert.equal(
				await b.evaluate("document.querySelector('[data-outcome]')?.dataset.outcome"),
				"succeeded",
				await b.text("[data-runs]"),
			);
			assert.deepEqual(JSON.parse(await b.text("[data-result=result]")), ["Plan release"]);
			assert.deepEqual([b.errors, b.warnings], [[], []]);
		} finally {
			await page.close(context);
		}
	},
);

it(
	"a saved blank-instructions agent uses its connected text as the exact model message on each run",
	{ skip: BROWSER_SKIP, timeout: 90000 },
	async (t) => {
		const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-workflow-prompt-")));
		t.after(() => rm(dir, { recursive: true, force: true }));
		const fixture = await recordingProvider(dir);
		const page = await openPage(
			{ plugins: [root, fixture.provider], as: owner, viewport: DESKTOP, colorScheme: "dark" },
			context,
		);
		t.after(() => page.close(context));
		const { browser: b, server } = page;
		const { FauxModelProvider } = await import(pathToFileURL(join(fixture.provider, "contract.ts")).href);
		const saved = "Create a haiku about the moon.";
		const override = "  Now write a second poem.\nAbout snow. ❄️";
		await server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const workspace = await things.pi({}, ctx);
			const by = { kind: "person", person: page.as.person } as const;
			const { thing } = await makeThing(
				things,
				FauxModelProvider,
				{ workspace, by, name: "Offline", input: {} },
				ctx,
			);
			const graph = chain([
				{ kind: "trigger", id: "start", label: "Manual start", mode: "manual" },
				{ kind: "input", id: "input", label: "Text input", type: "text", text: saved },
				{
					kind: "agent",
					id: "agent",
					label: "Pi agent",
					prompt: "",
					model: { provider: thing as ProviderId, model: ids.model("faux-1"), thinking: "off" },
				},
				{ kind: "output", id: "result", label: "Result", format: "text" },
			]);
			// Storage order is not the data flow. A saved workflow must work without re-saving or rewiring.
			graph.nodes.reverse();
			await makeThing(things, WorkflowKind, { workspace, by, name: "Text pass-through", input: { graph } }, ctx);
		}, context);
		await page.open(`/?app=${WorkflowsApp}`);
		await b.settled("[data-workflow-row]");
		assert.match(await b.text("[data-workflow-row]"), /Ready/);
		await b.click("[data-workflow-row]");
		await b.settled("[data-run]:not(:disabled)");
		await b.settled("[data-workflow-node=agent]");
		assert.match(await b.text("[data-workflow-node=agent]"), /Prompt: Text input/);
		await b.click("[data-workflow-node=agent]");
		await b.settled("[data-prompt-sources]");
		assert.ok((await b.text("[data-prompt-sources]")).includes(saved));
		assert.match(await b.text("[data-inspect=agent]"), /Instructions \(optional\)/);
		if (process.env.WF_SHOTS) await b.screenshot(`${process.env.WF_SHOTS}/connected-prompt.png`);
		await b.click("[aria-label='Disconnect Text input']");
		await b.wait("document.querySelector('[data-run]').disabled && !document.querySelector('[data-prompt-sources]')");
		assert.match(await b.text("[data-workflow-node=agent]"), /Add instructions/);
		await b.click("[aria-label=Undo]");
		await b.settled("[data-run]:not(:disabled)");
		await b.click("[data-mode=steps]");
		await b.settled("[data-step=agent]");
		assert.match(await b.text("[data-step=agent]"), /Prompt: Text input/);
		for (const text of [saved, override]) {
			await b.click("[data-run]");
			await b.settled("[data-run-input=input]");
			assert.equal(await b.evaluate("document.querySelector('[data-run-input=input]').value"), saved);
			if (text !== saved) {
				await b.evaluate("document.querySelector('[data-run-input=input]').select()");
				await b.call("Input.insertText", { text });
			}
			await b.click("[data-launch]");
			await b.settled("[data-result=result]");
			assert.equal(await b.text("[data-result=result]"), "Answered by faux-1");
			await b.click("[aria-label='Close history']");
			await b.wait("!document.querySelector('[data-runs]')");
		}
		// A second direct connection carries context in addition to the task.
		await b.click("[data-step=agent]");
		await b.wait('!!document.querySelector(\'[aria-label="Connect step"] option[value="start:agent"]\')');
		await b.evaluate(
			`(()=>{const n=document.querySelector("[aria-label='Connect step']"); n.value="start:agent"; n.dispatchEvent(new Event("change",{bubbles:true}));})()`,
		);
		await b.click("[data-connect]");
		await b.wait("document.querySelector('[data-step=agent]').textContent.includes('Prompt: 2 sources')");
		const preview = await b.text("[data-prompt-sources]");
		assert.match(preview, /Text input.*Manual start.*Optional event text/s);
		await b.click("[data-save]");
		await b.settled("[data-run]:not(:disabled)");
		await b.click("[data-run]");
		await b.type("[data-event-input]", "Event context");
		await b.click("[data-launch]");
		await b.settled("[data-result=result]");
		const calls = (await readFile(fixture.events, "utf8"))
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		assert.deepEqual(
			calls.map(({ messages }) =>
				messages
					.filter((message: { role: string }) => message.role === "user")
					.map((message: { content: unknown }) => message.content),
			),
			[saved, override, `[input]\n${saved}\n\n[start]\nEvent context`].map((text) => [[{ type: "text", text }]]),
		);
		assert.deepEqual([b.errors, b.warnings], [[], []]);
	},
);
