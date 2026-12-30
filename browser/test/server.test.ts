import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until, withTicks } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	owner,
	person,
	refused,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { BrowserShortcut } from "../contract.ts";
import { Desktop, MAIN, SharedTab, TEMP } from "../own.ts";
import { fixture } from "./fixture.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

async function ask(h: TestHarness, code: string) {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await h.ask("Use the browser.", context)).status, "done");
	const result = h.results().at(-1)!;
	assert.equal(result.isError, false, result.text);
	return result.text;
}

test("Pi: owners manage profiles; people and workers cannot open the other contract", async () => {
	const server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	try {
		const as = await owner(server, context);
		const client = await server.client(as, context);
		const viewer = await server.client(await person(server, { name: "Visitor" }, context), context);
		await viewer.root((ctx) => refused(ctx.get(Desktop, { scope: "" })), context);
		await client.root(async (ctx) => {
			await refused(ctx.get(SharedTab, {}));
			const desktop = await ctx.get(Desktop, { scope: "" });
			const session = await ctx.get(Desktop, { scope: "demo" });
			assert.equal(desktop.status.value.profile, MAIN);
			assert.equal(session.status.value.running, false);
			await desktop.command({ profile: MAIN, command: { kind: "create", name: "Work" } }, ctx);
			assert.deepEqual(session.status.value.profiles, [MAIN, "Work"]);
			assert.equal(desktop.status.value.profile, "Work");
			assert.equal(session.status.value.profile, MAIN);
			await session.command({ profile: MAIN, command: { kind: "temporary" } }, ctx);
			assert.equal(session.status.value.profile, TEMP);
			await session.command({ profile: TEMP, command: { kind: "quit" } }, ctx);
			assert.equal(session.status.value.profile, MAIN);
		}, context);
		const h = await testHarness(server, { plugins: [ROOT] }, context);
		try {
			const by = { kind: "person", person: as.person } as const;
			const workspace = h.workspace;
			const { thing } = await server.host.root(async (ctx) => {
				const args = { workspace, name: "Browser", input: {}, by };
				return makeThing(await ctx.get(Things, {}), BrowserShortcut, args, ctx);
			}, context);
			await client.root(async (ctx) => {
				const shortcut = await ctx.get(BrowserShortcut.contract, { workspace, thing });
				assert.equal(withTicks(shortcut, "read")?.scope.value, h.session);
			}, context);
			await h.host.root((ctx) => refused(ctx.get(BrowserShortcut.contract, { workspace, thing })), context);
			await h.host.root((ctx) => refused(ctx.get(Desktop, { scope: h.session })), context);
			await ask(h, `return await tools.nothumanwork__browser__tools__open({});`);
			await client.root(async (ctx) => {
				const ui = await ctx.get(Desktop, { scope: h.session });
				assert.equal(ui.proposal.value, "");
				assert.equal(ui.status.value.running, false);
				assert.equal(ui.status.value.grant, null);
			}, context);
			await ask(h, `return await tools.nothumanwork__browser__tools__open({url:"https://example.org"});`);
			await client.root(async (ctx) => {
				const ui = await ctx.get(Desktop, { scope: h.session });
				assert.equal(ui.proposal.value, "https://example.org/");
				assert.equal(ui.status.value.running, false);
				assert.equal((await ctx.get(Desktop, { scope: "demo" })).proposal.value, "");
				await ui.dismiss({ url: ui.proposal.value }, ctx);
				assert.equal(ui.proposal.value, "");
			}, context);
			const response = await ask(h, `return await tools.nothumanwork__browser__tools__read({});`);
			assert.match(response, /manual/);
			assert.match(response, /Share site/);
			assert.deepEqual(h.errors, []);
		} finally {
			await h.close(context);
		}
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});

test("Pi: the bundled worker uses only the granted tab in a real browser", { skip: BROWSER_SKIP }, async () => {
	process.env.PI_BROWSER_CHROME = process.env.CHROMIUM_BIN;
	const server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	const site = await fixture();
	try {
		const h = await testHarness(server, { plugins: [ROOT] }, context);
		try {
			const client = await server.client(await owner(server, context), context);
			await client.root(async (ctx) => {
				const ui = await ctx.get(Desktop, { scope: h.session });
				await ui.command({ profile: MAIN, command: { kind: "open", url: site.origin } }, ctx);
				const state = await until(
					ui.status,
					(s) => s.tabs.some((t) => t.title === "Local fixture"),
					within("local fixture", ctx),
				);
				await ui.command(
					{ profile: MAIN, command: { kind: "share", tab: state.selected, origin: site.origin } },
					ctx,
				);
				const result = await ask(
					h,
					`const T="nothumanwork__browser__tools__"; const page=await tools[T+"read"]({});
				if(page.kind!=="page") return page;
				await tools[T+"fill"]({ref:page.controls.find(c=>c.label==="Query").ref,text:"A real worker"});
				await tools[T+"click"]({ref:page.controls.find(c=>c.label==="Save").ref});
				return await tools[T+"read"]({});`,
				);
				assert.match(result, /A real worker/);
				await ui.command({ profile: MAIN, command: { kind: "stop" } }, ctx);
				assert.match(await ask(h, `return await tools.nothumanwork__browser__tools__read({});`), /manual/);
				await ui.command({ profile: MAIN, command: { kind: "quit" } }, ctx);
			}, context);
		} finally {
			await h.close(context);
		}
		assert.deepEqual(server.errors, []);
	} finally {
		site.close();
		await server.close(context);
	}
});

test(
	"Pi vault: owner-only save, update, restart, fill and forget; private by profile, tab and exact origin",
	{ skip: BROWSER_SKIP },
	async () => {
		process.env.PI_BROWSER_CHROME = process.env.CHROMIUM_BIN;
		let server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
		const site = await fixture();
		const otherSite = await fixture();
		const { origin } = site;
		try {
			const client = await server.client(await owner(server, context), context);
			await client.root(async (ctx) => {
				const ui = await ctx.get(Desktop, { scope: "alice" });
				await ui.command({ profile: MAIN, command: { kind: "open", url: `${origin}/signin` } }, ctx);
				const { selected: tab } = await until(
					ui.status,
					(s) => s.tabs.some((t) => t.title === "Sign in"),
					within("login page", ctx),
				);
				const target = { profile: MAIN, tab, origin };
				const save = { kind: "save", username: "demo@example.test", password: "sample-for-login-test" } as const;
				assert.equal(await ui.login({ ...target, action: { kind: "check" } }, ctx), "empty");
				assert.equal(await ui.login({ ...target, origin: otherSite.origin, action: save }, ctx), "unsafe");
				assert.equal(await ui.login({ ...target, profile: TEMP, action: save }, ctx), "unsafe");
				assert.equal(await ui.login({ ...target, action: { ...save, password: "old-test-value" } }, ctx), "saved");
				assert.equal(await ui.login({ ...target, action: save }, ctx), "saved");
				assert.doesNotMatch(
					JSON.stringify(ui.status.value),
					/sample-for-login-test|demo@example.test|old-test-value/,
				);
				const session = await ctx.get(Desktop, { scope: "another" });
				assert.equal(await session.login({ ...target, action: { kind: "fill" } }, ctx), "unsafe");
				await session.command({ profile: MAIN, command: { kind: "select", tab } }, ctx);
				assert.equal(await session.login({ ...target, action: { kind: "check" } }, ctx), "saved");
				await ui.command({ profile: MAIN, command: { kind: "share", tab, origin } }, ctx);
				assert.equal(await session.login({ ...target, action: { kind: "fill" } }, ctx), "shared");
				assert.equal(await ui.login({ ...target, action: { kind: "forget" } }, ctx), "shared");
				await ui.command({ profile: MAIN, command: { kind: "stop" } }, ctx);
				await ui.command({ profile: MAIN, command: { kind: "go", tab, url: `${origin}/unsafe` } }, ctx);
				await until(
					ui.status,
					(s) => s.tabs.some((t) => t.title === "Different target"),
					within("cross-site form", ctx),
				);
				assert.equal(await ui.login({ ...target, action: { kind: "fill" } }, ctx), "noForm");
				await ui.command({ profile: MAIN, command: { kind: "go", tab, url: `${otherSite.origin}/signin` } }, ctx);
				await until(
					ui.status,
					(s) => s.tabs.some((t) => t.title === "Sign in" && t.url.startsWith(otherSite.origin)),
					within("other site", ctx),
				);
				assert.equal(await ui.login({ ...target, action: { kind: "fill" } }, ctx), "unsafe");
				assert.equal(
					await ui.login({ ...target, origin: otherSite.origin, action: { kind: "check" } }, ctx),
					"empty",
				);
				await session.command({ profile: MAIN, command: { kind: "create", name: "Personal" } }, ctx);
				await session.command({ profile: "Personal", command: { kind: "open", url: `${origin}/signin` } }, ctx);
				const second = await until(
					session.status,
					(s) => s.tabs.some((t) => t.title === "Sign in"),
					within("new profile", ctx),
				);
				assert.equal(
					await session.login(
						{ profile: "Personal", tab: second.selected, origin, action: { kind: "check" } },
						ctx,
					),
					"empty",
				);
			}, context);
			assert.deepEqual(server.errors, []);
			server = await server.restart(context);
			// Inspect only the disposable Pi server's store, not the Chrome cache of the mock form itself.
			const dir = join(server.dataDir, "server");
			const stores = (await readdir(dir)).filter((name) => name.startsWith("store.sqlite"));
			assert.ok(stores.includes("store.sqlite"));
			for (const file of stores) {
				const bytes = await readFile(join(dir, file));
				for (const marker of ["old-test-value", "demo@example.test", "sample-for-login-test"]) {
					assert.equal(bytes.includes(marker), false, `Plaintext login found in test ${file}`);
				}
			}
			const h = await testHarness(server, { plugins: [ROOT] }, context);
			try {
				const next = await server.client(await owner(server, context), context);
				await next.root(async (ctx) => {
					const ui = await ctx.get(Desktop, { scope: h.session });
					await ui.command({ profile: MAIN, command: { kind: "open", url: `${origin}/signin#remove` } }, ctx);
					const { selected: tab } = await until(
						ui.status,
						(s) => s.tabs.some((t) => t.title === "Sign in"),
						within("login after restart", ctx),
					);
					const target = { profile: MAIN, tab, origin };
					assert.equal(await ui.login({ ...target, action: { kind: "check" } }, ctx), "saved");
					assert.equal(await ui.login({ ...target, action: { kind: "fill" } }, ctx), "filled");
					await until(
						ui.status,
						(s) => s.tabs.some((t) => t.title === "Ready to submit"),
						within("fill without submission", ctx),
					);
					// The fixture removes the form after fill. The document must still be private.
					await ui.command({ profile: MAIN, command: { kind: "share", tab, origin } }, ctx);
					const response = await ask(h, `return await tools.nothumanwork__browser__tools__read({});`);
					assert.match(response, /manual/);
					assert.doesNotMatch(response, /sample-for-login-test|demo@example.test|Ready to submit/);
					assert.equal(ui.status.value.grant, null);
					assert.equal(await ui.login({ ...target, action: { kind: "forget" } }, ctx), "empty");
					assert.equal(await ui.login({ ...target, action: { kind: "fill" } }, ctx), "empty");
				}, context);
			} finally {
				await h.close(context);
			}
			assert.deepEqual(server.errors, []);
		} finally {
			site.close();
			otherSite.close();
			await server.close(context);
		}
	},
);
