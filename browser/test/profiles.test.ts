import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Browser, SHARE_MS } from "../browser.ts";
import { type ChromeEvent, chromeArguments, type Launch, type Send } from "../chrome.ts";
import { forScope, MAIN, type Profile, TEMP } from "../own.ts";
import { Profiles } from "../profiles.ts";
import { addressBar, loginOrigin, siteOf, webAddress } from "../sites.ts";

test("the address bar accepts local ports and web URLs, never scripts, files or embedded credentials", () => {
	assert.equal(addressBar("Example.org/abc"), "https://example.org/abc");
	assert.equal(addressBar("  localhost:8081/path  "), "http://localhost:8081/path");
	assert.equal(addressBar("find an example"), "https://www.google.com/search?q=find%20an%20example");
	for (const value of [
		"file:///tmp/a",
		"javascript:alert(1)",
		"chrome://settings",
		"chrome-extension://abcd/index",
		"data:text/html,test",
		"https://name:password@site.test/",
		"",
	]) {
		assert.equal(addressBar(value), undefined);
		assert.equal(webAddress(value), undefined);
	}
	assert.equal(siteOf("https://example.org:8081/path?key=secret"), "https://example.org:8081");
	for (const value of [
		"https://chromewebstore.google.com/",
		"https://my.1password.com/",
		"https://passwords.google.com/",
		"https://my.1password.eu./",
		"https://chrome.google.com/webstore",
		"about:blank",
	])
		assert.equal(siteOf(value), undefined);
});

test("Default is shared, named choices survive restarts and only temporary directories are deleted", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-browser-"));
	let state: Profile[] = [];
	const load = () =>
		new Profiles(root, (s) => {
			state = s;
		}).load();
	let pool = await load();
	try {
		assert.equal(pool.current("A"), pool.current("B"));
		for (const name of ["..", "../Default", "Temporary", "DEFAULT", "", "x/../y"])
			await assert.rejects(pool.command("A", MAIN, { kind: "create", name }));
		await pool.command("A", MAIN, { kind: "create", name: "Work" });
		assert.notEqual(pool.current("A"), pool.current("B"));
		await pool.command("B", MAIN, { kind: "switch", name: "Work" });
		assert.equal(pool.current("A"), pool.current("B"));
		await pool.close();
		pool = await load();
		assert.equal(forScope(state, "A").profile, "Work");
		assert.equal(forScope(state, "B").profile, "Work");
		assert.equal(forScope(state, "C").profile, MAIN);
		await pool.command("A", "Work", { kind: "temporary" });
		await pool.command("C", MAIN, { kind: "temporary" });
		assert.notEqual(pool.current("A"), pool.current("C"));
		assert.equal((await readdir(root)).filter((n) => n.startsWith("temporary-")).length, 2);
		await pool.command("A", TEMP, { kind: "quit" });
		assert.equal(forScope(state, "A").profile, MAIN);
		assert.equal(forScope(state, "B").profile, "Work");
		assert.equal(forScope(state, "C").profile, TEMP);
		await pool.close();
		assert.deepEqual((await readdir(root)).sort(), ["choices.json", "profile-Work"]);
	} finally {
		await pool.close();
		await rm(root, { recursive: true, force: true });
	}
});

const origin = "https://example.org";
// A tiny pipe peer for time, permission and navigation tests. No Chrome or network needed.
function fake() {
	let report: (event: ChromeEvent) => void;
	const change = (url: string) =>
		report({
			method: "Target.targetInfoChanged",
			params: { targetInfo: { targetId: "tab", type: "page", title: "Demo", url } },
		});
	let launches = 0;
	const launch: Launch = async (event, ended) => {
		report = event;
		launches++;
		const send: Send = async <T>(method: string) => {
			if (method === "Target.setDiscoverTargets") change(origin);
			if (method === "Target.createTarget") return { targetId: "tab" } as T;
			if (method === "Target.getTargets") return { targetInfos: [] } as T;
			return {} as T;
		};
		return { send, close: async () => ended() };
	};
	const browser = new Browser(MAIN, launch, () => {});
	browser.join("A");
	browser.join("B");
	const share = (session: string) => browser.command(session, { kind: "share", tab: "tab", origin });
	const view = (session: string) => forScope([browser.status], session);
	return { browser, view, share, change, count: () => launches };
}

test("simultaneous sessions launch once; a tab stays with its approved session and origin", async () => {
	const { browser, view, share, change, count } = fake();
	try {
		await Promise.all([browser.command("A", { kind: "open" }), browser.command("B", { kind: "open" })]);
		assert.equal(count(), 1);
		await share("A");
		await assert.rejects(share("B"), /another session/);
		assert.equal((await browser.agent("B", { kind: "read" })).kind, "manual");
		change(`${origin}/other`);
		assert.equal(view("A").grant?.origin, origin);
		change("https://another.example.org/");
		assert.equal(view("A").grant, null);
		assert.equal(view("A").paused, true);
		await assert.rejects(share("A"));
		change(origin);
		await share("A");
		await browser.command("B", { kind: "revoke", tab: "tab" });
		assert.equal(view("A").grant, null);
		await share("B");
		await browser.command("B", { kind: "quit" });
		assert.equal(view("B").grant, null);
	} finally {
		await browser.dispose();
	}
});

test("a grant expires in 30 minutes without another agent action", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1 });
	const { browser, view, share } = fake();
	try {
		await browser.command("A", { kind: "open" });
		await share("A");
		t.mock.timers.tick(SHARE_MS - 1);
		assert.ok(view("A").grant);
		t.mock.timers.tick(1);
		assert.equal(view("A").grant, null);
		assert.equal((await browser.agent("A", { kind: "read" })).kind, "manual");
	} finally {
		await browser.dispose();
	}
});

test("Chrome is always offscreen, on a private pipe, with an explicit profile", () => {
	const profile = "/Users/Test User/Chrome's profile";
	const args = chromeArguments(profile);
	assert.ok(args.includes("--headless=new"));
	assert.ok(args.includes(`--user-data-dir=${profile}`));
	assert.ok(args.includes("--remote-debugging-pipe"));
	assert.doesNotMatch(args.join(" "), /disable-extensions|incognito|no-sandbox|remote-debugging-port|load-extension/);
	assert.equal(loginOrigin("http://example.org"), undefined);
	assert.equal(loginOrigin("https://example.org/login"), "https://example.org");
});
