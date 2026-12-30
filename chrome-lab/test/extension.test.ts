import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";

const { JSDOM } = createRequire(import.meta.url)("jsdom");
const extension = new URL("../extension/", import.meta.url);
const origin = "http://127.0.0.1:8765";
const extensionId = "ooimdopljekklhiooeolfaagkimkchhn";
const popup = `chrome-extension://${extensionId}/popup.html`;
const file = (name: string) => readFileSync(new URL(name, extension));

test("unpacked manifest: stable native host identity, owner activation, no host access", () => {
	const manifest = JSON.parse(file("manifest.json").toString());
	const digest = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex");
	assert.equal(
		digest.slice(0, 32).replace(/./g, (c) => String.fromCharCode(97 + Number.parseInt(c, 16))),
		extensionId,
	);
	assert.equal(manifest.manifest_version, 3);
	assert.deepEqual(manifest.permissions, ["activeTab", "scripting", "nativeMessaging"]);
	for (const key of ["host_permissions", "optional_permissions", "content_scripts", "externally_connectable"])
		assert.ok(!(key in manifest));
	assert.equal(manifest.commands._execute_action.suggested_key.default, "Ctrl+Shift+Y");
	assert.equal(manifest.action.default_title, "Share with Pi");
	assert.equal(manifest.action.default_popup, "popup.html");
	for (const [size, path] of Object.entries<string>(manifest.icons))
		assert.equal(file(path).readUInt32BE(16), Number(size));
});

function event() {
	let listener: (...args: unknown[]) => unknown;
	return {
		addListener(callback: typeof listener) {
			listener = callback;
		},
		fire(...args: unknown[]) {
			return listener(...args);
		},
	};
}

// jsdom supplies the DOM, not layout. Give each node a visible rectangle except where the fixture says otherwise.
function demo(html?: string) {
	const win: Window & typeof globalThis = new JSDOM(
		html ??
			`<h1>Demo</h1><label>Note<input data-pi-demo value="private"></label>
		<button data-pi-demo>Add</button><button>Unmarked</button><textarea>private</textarea>
		<select><option>private</option></select><div contenteditable>private</div><p hidden>private</p>
		<p class="outside">private</p><button data-pi-demo class="covered">private</button>`,
		{ url: origin, pretendToBeVisual: true },
	).window;
	let hit: Element | null;
	function box(el: Element) {
		hit = el.matches(".covered") ? null : el;
		return new win.DOMRect(0, el.matches(".outside") ? 2000 : 10, 100, 20);
	}
	win.Element.prototype.getBoundingClientRect = function () {
		return box(this);
	};
	win.Element.prototype.checkVisibility = () => true;
	win.Range.prototype.getClientRects = function () {
		return [box(this.startContainer.parentElement!)] as unknown as DOMRectList;
	};
	win.document.elementFromPoint = () => hit;
	win.performance.getEntriesByType = () => [];
	return win;
}

interface Injection {
	func: (...args: unknown[]) => unknown;
	args: unknown[];
	target: unknown;
	world: string;
}
interface Message {
	type: string;
	id: string;
	answer?: { kind: string; text: string; controls: { ref: string; label: string; role: string }[] };
}

async function lab(t: TestContext, html?: string) {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1800000000000 });
	const win = demo(html);
	const ui: Document = new JSDOM(file("popup.html").toString(), { url: popup }).window.document;
	const tab = { id: 7, windowId: 1, active: true, url: `${origin}/`, status: "complete" };
	const windows = { onFocusChanged: event(), WINDOW_ID_NONE: -1 };
	const tabs = {
		query: async (query: unknown) => {
			assert.deepEqual(query, { active: true, currentWindow: true });
			return [tab];
		},
		get: async (id: number) => {
			assert.equal(id, tab.id);
			return tab;
		},
		onUpdated: event(),
		onRemoved: event(),
		onActivated: event(),
		onReplaced: event(),
		onDetached: event(),
	};
	const sent: Message[] = [];
	const port = {
		onMessage: event(),
		onDisconnect: event(),
		postMessage: (message: Message) => sent.push(message),
		disconnect: t.mock.fn(),
	};
	const runtime = {
		id: extensionId,
		getURL: (name: string) => new URL(name, popup).href,
		onMessage: event(),
		connectNative: t.mock.fn((name: string) => {
			assert.equal(name, "com.nothumanwork.chromelab");
			return port;
		}),
		sendMessage: (request: unknown) =>
			new Promise((resolve) => runtime.onMessage.fire(request, { id: extensionId, url: popup }, resolve)),
	};
	const frame = { frameId: 0, documentId: "original" };
	const executeScript = t.mock.fn(async ({ world, target, args, func }: Injection) => {
		assert.equal(world, "ISOLATED");
		assert.deepEqual(
			target,
			args[0] ? { tabId: tab.id, documentIds: ["original"] } : { tabId: tab.id, frameIds: [0] },
		);
		return [{ ...frame, result: func(...args) }];
	});
	const chrome = { runtime, tabs, windows, scripting: { executeScript }, action: { setBadgeText: async () => {} } };
	Object.assign(globalThis, { chrome, window: win, document: ui });
	t.after(() => {
		win.close();
		ui.defaultView?.close();
		for (const key of ["window", "document", "chrome"]) Reflect.deleteProperty(globalThis, key);
	});
	const load = (name: string) => import(new URL(`${name}.js?${encodeURIComponent(t.name)}`, extension).href);
	await load("worker");
	const owner = (type: string) => runtime.sendMessage({ type, tabId: tab.id });
	const host = (message: object) => port.onMessage.fire({ id: sent[0]!.id, ...message });
	const grant = (ttl = 60000) => host({ type: "grant", expires: Date.now() + ttl });
	const act = (seq: number, action: object = { kind: "read" }) => host({ type: "act", seq, action });
	return { tab, tabs, windows, win, ui, frame, sent, port, runtime, executeScript, load, owner, host, grant, act };
}

test("opening Share with Pi is inert; owner click offers only the origin and Stop disconnects", async (t) => {
	const { load, ui, runtime, executeScript, sent, port, grant } = await lab(t);
	await load("popup");
	assert.equal(ui.querySelector("#origin")?.textContent, origin);
	assert.equal(executeScript.mock.callCount(), 0);
	assert.equal(runtime.connectNative.mock.callCount(), 0);
	const button = ui.querySelector("button")!;
	assert.equal(button.textContent, "Share this tab");
	button.click();
	await setImmediate();
	const id = sent[0]!.id;
	assert.match(id, /^[\da-f-]{36}$/);
	assert.deepEqual(sent, [{ type: "offer", id, origin }]);
	assert.match(ui.querySelector("p")!.textContent, /Approve.*Pi/);
	await grant();
	t.mock.timers.tick(1000);
	await setImmediate();
	assert.equal(button.textContent, "Stop sharing");
	button.click();
	await setImmediate();
	assert.deepEqual(sent.at(-1), { type: "stop", id });
	assert.equal(port.disconnect.mock.callCount(), 1);
});

test("reject other senders and sites, credentials, origin lookalikes and inactive tabs without injecting", async (t) => {
	const { load, ui, runtime, executeScript, owner, tab } = await lab(t);
	assert.equal(
		runtime.onMessage.fire({ type: "offer", tabId: 7 }, { id: extensionId, url: popup, tab }, assert.fail),
		undefined,
	);
	tab.active = false;
	assert.equal(await owner("offer"), "blocked");
	tab.active = true;
	for (const url of [
		"http://user@127.0.0.1:8765",
		`blob:${origin}/doc`,
		`${origin}/other`,
		`${origin}/?other`,
		`${origin}/#other`,
		`${origin}0/`,
		"https://chromewebstore.google.com/path",
	]) {
		tab.url = url;
		assert.equal(await owner("offer"), "blocked");
	}
	await load("popup");
	assert.equal(ui.querySelector("#origin")?.textContent, "https://chromewebstore.google.com");
	assert.ok(ui.querySelector("button")!.disabled);
	assert.equal(executeScript.mock.callCount(), 0);
	assert.equal(runtime.connectNative.mock.callCount(), 0);
});

test("the offline fixture exposes only its sample-note controls, not either navigation link", async (t) => {
	// Parse local HTML as inert markup. No scripts run and no resources are loaded.
	const { owner, grant, act, sent } = await lab(t, file("../vm/demo.html").toString());
	assert.equal(await owner("offer"), "pending");
	await grant();
	await act(1);
	const page = sent[1]!.answer!;
	assert.equal(page.kind, "page");
	assert.deepEqual(
		page.controls.map(({ label, role }) => [label, role]),
		[
			["Sample note", "textbox"],
			["Save note", "button"],
		],
	);
	assert.doesNotMatch(page.text, /https?:|localStorage/);
	await act(2, { kind: "fill", ref: page.controls[0]!.ref, text: "x".repeat(120) });
	assert.equal(sent.at(-1)?.answer?.kind, "done");
	await act(3, { kind: "click", ref: page.controls[0]!.ref });
	assert.equal(sent.at(-1)?.answer?.kind, "retry");
});

test("grant permits visible text and only marked controls; never return values or reuse stale refs", async (t) => {
	const { win, sent, owner, grant, act } = await lab(t);
	assert.equal(await owner("offer"), "pending");
	await grant();
	await act(1);
	const { id } = sent[0]!;
	const page = sent[1]!.answer!;
	const field = page.controls[0]!.ref;
	const ref = page.controls[1]!.ref;
	assert.deepEqual(sent[1], {
		type: "result",
		id,
		seq: 1,
		answer: {
			kind: "page",
			text: "Demo\nNote\nAdd\nUnmarked",
			controls: [
				{ ref: field, label: "Note", role: "textbox" },
				{ ref, label: "Add", role: "button" },
			],
		},
	});
	const input = win.document.querySelector("input")!;
	const button = win.document.querySelector("button")!;
	const clicked = t.mock.fn();
	button.addEventListener("click", clicked);
	await act(2, { kind: "fill", ref: field, text: "new value" });
	assert.equal(input.value, "new value");
	await act(3, { kind: "click", ref });
	assert.equal(clicked.mock.callCount(), 1);
	button.removeAttribute("data-pi-demo");
	await act(4, { kind: "click", ref });
	assert.equal(sent.at(-1)?.answer?.kind, "retry");
	button.setAttribute("data-pi-demo", "");
	await act(5);
	assert.doesNotMatch(JSON.stringify(sent), /new value/);
	await act(6, { kind: "click", ref });
	assert.equal(sent.at(-1)?.answer?.kind, "retry");
	assert.equal(clicked.mock.callCount(), 1);
	const scroll = t.mock.method(win, "scrollBy", () => {});
	await act(7, { kind: "scroll", direction: "down" });
	assert.equal(scroll.mock.callCount(), 1);
});

test("bound page data and drop a pending action if the owner stops during the tab check", async (t) => {
	const { owner, grant, act, executeScript, sent } = await lab(
		t,
		`<button data-pi-demo>${"x".repeat(13000)}</button>`,
	);
	await owner("offer");
	await grant();
	await act(1);
	const page = sent[1]!.answer!;
	assert.equal(page.text.length, 12000);
	const control = page.controls[0]!;
	assert.equal(control.label.length, 160);
	assert.ok(control.ref.length <= 64 && control.role.length <= 60);
	const pending = act(2, { kind: "click", ref: control.ref });
	await owner("stop");
	await pending;
	assert.equal(executeScript.mock.callCount(), 2);
	assert.deepEqual(
		sent.map((m) => m.type),
		["offer", "result", "stop"],
	);
});

test("sensitive fields and verification block offers; a new rate limit revokes without page data", async (t) => {
	const { win, owner, grant, act, sent, runtime } = await lab(t);
	for (const html of [
		'<input hidden type="password">',
		'<input autocomplete="one-time-code">',
		'<input autocomplete="cc-number">',
		"<p>Verify you are human</p>",
		"<iframe></iframe>",
	]) {
		win.document.body.innerHTML = html;
		assert.equal(await owner("offer"), "blocked");
	}
	assert.equal(runtime.connectNative.mock.callCount(), 0);
	win.document.body.innerHTML = "<p>Ready</p>";
	await owner("offer");
	await grant();
	win.document.body.innerHTML = "<p>Too many requests</p>";
	await act(1);
	const { id } = sent[0]!;
	assert.deepEqual(sent.slice(1), [
		{ type: "result", id, seq: 1, answer: { kind: "manual" } },
		{ type: "stop", id },
	]);
});

type Scenario = (session: Awaited<ReturnType<typeof lab>>, t: TestContext) => unknown;
const beforeGrant: Record<string, Scenario> = {
	"act before grant": ({ act }) => act(1),
	"other id": ({ host }) => host({ type: "grant", id: "other", expires: Date.now() + 100 }),
	"long grant": ({ grant }) => grant(1800001),
	"offer expiry": (_, t) => t.mock.timers.tick(60000),
};
const afterGrant: Record<string, Scenario> = {
	"grant expiry": (_, t) => t.mock.timers.tick(1800000),
	stop: ({ host }) => host({ type: "stop" }),
	"tab switch": ({ tabs }) => tabs.onActivated.fire({ tabId: 8 }),
	"window switch": ({ windows }) => windows.onFocusChanged.fire(2),
	reload: ({ tabs, tab }) => tabs.onUpdated.fire(tab.id, { status: "loading" }),
	close: ({ tabs, tab }) => tabs.onRemoved.fire(tab.id),
	disconnect: ({ port }) => port.onDisconnect.fire(),
	"unknown action": ({ act }) => act(1, { kind: "navigate" }),
	"invalid sequence": ({ act }) => act(0),
	"oversized fill": ({ act }) => act(1, { kind: "fill", ref: "field", text: "x".repeat(121) }),
	"origin change": ({ tab, act }) => {
		tab.url = "http://localhost:8765/";
		return act(1);
	},
	"document change": ({ frame, act }) => {
		frame.documentId = "replaced";
		return act(1);
	},
	replay: async ({ act }) => {
		await act(1);
		await act(1);
	},
};
for (const [reason, trigger] of Object.entries({ ...beforeGrant, ...afterGrant })) {
	test(`fail closed on ${reason}`, async (t) => {
		const session = await lab(t);
		const { sent, grant, act, owner, port, executeScript } = session;
		await owner("offer");
		if (reason in afterGrant) await grant(1800000);
		await trigger(session, t);
		await act(2);
		assert.equal(await owner("status"), "idle");
		assert.equal(port.disconnect.mock.callCount(), 1);
		assert.deepEqual(sent.at(-1), { type: "stop", id: sent[0]!.id });
		assert.equal(executeScript.mock.callCount(), ["replay", "document change"].includes(reason) ? 2 : 1);
		assert.equal(sent.filter((m) => m.answer?.kind === "page").length, reason === "replay" ? 1 : 0);
	});
}
