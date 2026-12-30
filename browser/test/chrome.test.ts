import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { launchChrome } from "../chrome.ts";
import { type Command, forScope, MAIN, type Profile } from "../own.ts";
import { Profiles } from "../profiles.ts";

import { fixture } from "./fixture.ts";

async function eventually<T>(check: () => T | undefined): Promise<T> {
	for (let i = 0; i < 200; i++) {
		const result = check();
		if (result !== undefined) return result;
		await wait(50);
	}
	throw new Error("Timed out waiting for a tab");
}

test(
	"real Chrome: a shared profile, separate tabs and grants, pause for a person, persistence and opt-outs",
	{ skip: process.env.PI_ROAM_BROWSER_TESTS !== "1" || !process.env.CHROMIUM_BIN },
	async () => {
		const root = await mkdtemp(join(tmpdir(), "pi-browser-"));
		const site = await fixture();
		const { origin } = site;
		let profiles: Profile[] = [];
		const load = () =>
			new Profiles(
				root,
				(state) => {
					profiles = state;
				},
				(folder) => launchChrome(folder, process.env.CHROMIUM_BIN),
			).load();
		let pool = await load();
		try {
			const view = (scope: string) => forScope(profiles, scope);
			const run = (scope: string, cmd: Command) => pool.command(scope, view(scope).profile, cmd);
			const active = async (scope: string, title: string) =>
				eventually(() => view(scope).tabs.find((t) => t.id === view(scope).selected && t.title === title)?.id);
			const open = async (scope: string) => {
				await run(scope, { kind: "open", url: `${origin}/?private=omitted#fragment` });
				const tab = await active(scope, "Local fixture");
				await run(scope, { kind: "share", origin, tab });
				return tab;
			};
			const read = async (scope: string) => {
				const result = await pool.current(scope).agent(scope, { kind: "read" });
				assert.equal(result.kind, "page", JSON.stringify(result));
				return result;
			};
			const a = await open("A");
			const browser = pool.current("A");
			assert.equal(browser, pool.current("B"));
			assert.equal((await browser.agent("B", { kind: "read" })).kind, "manual");
			const first = await read("A");
			assert.equal(first.url, `${origin}/`);
			assert.doesNotMatch(JSON.stringify(first), /omitted|not-for-model|secret-draft|hidden-note|Below fold/);
			assert.equal(
				first.controls.some((c) => c.label === "Other"),
				false,
			);
			const query = first.controls.find((c) => c.label === "Query")!;
			const save = first.controls.find((c) => c.label === "Save")!;
			assert.deepEqual(await browser.agent("A", { kind: "fill", ref: query.ref, text: "shared marker" }), {
				kind: "done",
			});
			assert.deepEqual(await browser.agent("A", { kind: "click", ref: save.ref }), { kind: "done" });
			assert.match((await read("A")).text, /shared marker/);
			assert.equal((await browser.agent("A", { kind: "click", ref: save.ref })).kind, "retry");
			const frame = await browser.frame("A", a, origin, "");
			assert.ok(frame.jpeg?.startsWith("/9j/"));
			await assert.rejects(browser.frame("A", a, "https://other.invalid", ""), /tab changed/);
			await assert.rejects(
				browser.input("A", a, "https://other.invalid", { kind: "text", text: "stale input" }),
				/tab changed/,
			);
			await run("A", { kind: "stop" });
			await run("A", { kind: "share", tab: a, origin });
			assert.equal((await browser.agent("A", { kind: "click", ref: save.ref })).kind, "retry");
			const b = await open("B");
			assert.notEqual(a, b);
			assert.match((await read("B")).text, /shared marker/);
			assert.deepEqual(view("A").busy, [b]);
			await run("other", { kind: "select", tab: b });
			await assert.rejects(run("other", { kind: "share", tab: b, origin }), /another session/);
			assert.equal((await browser.agent("other", { kind: "read" })).kind, "manual");
			assert.equal((await browser.agent("A", { kind: "navigate", url: "https://other.invalid" })).kind, "manual");
			await browser.agent("A", { kind: "navigate", url: `${origin}/next` });
			await active("A", "Next");
			assert.match((await read("A")).text, /Next page/);
			assert.match((await read("B")).text, /shared marker/);
			await browser.agent("B", { kind: "scroll", direction: "down" });
			assert.match((await read("B")).text, /Below fold/);
			for (const [path, title] of [
				["login", "Login"],
				["limited", "Limited"],
				["verify", "Verification"],
			] as const) {
				await run("A", { kind: "go", tab: a, url: `${origin}/${path}` });
				await active("A", title);
				if (!view("A").grant) await run("A", { kind: "share", tab: a, origin });
				assert.equal((await browser.agent("A", { kind: "read" })).kind, "manual");
				assert.equal(view("A").grant, null);
				assert.equal(view("A").paused, true);
			}
			await run("B", { kind: "stop" });
			assert.equal((await browser.agent("B", { kind: "read" })).kind, "manual");
			await pool.close();
			pool = await load();
			await open("C");
			assert.match((await read("C")).text, /shared marker/);
			await run("C", { kind: "temporary" });
			await open("C");
			assert.match((await read("C")).text, /Fresh/);
			await run("C", { kind: "quit" });
			assert.equal(view("C").profile, MAIN);
			await run("C", { kind: "create", name: "Separate" });
			await open("C");
			assert.match((await read("C")).text, /Fresh/);
			assert.equal(view("A").profile, MAIN);
		} finally {
			await pool.close();
			site.close();
			await rm(root, { recursive: true, force: true, maxRetries: 4 });
		}
	},
);
