import { DEMO, eligible, onPage } from "./page.js";

// One transient offer or grant. The native port keeps this worker alive; never restore or reconnect it.
let current;
function badge(share, text) {
	chrome.action.setBadgeText({ tabId: share.tabId, text }).catch(() => {});
}
function stop(share) {
	if (!share || share !== current) return;
	current = undefined;
	clearTimeout(share.timer);
	badge(share, "");
	if (!share.port) return;
	try {
		share.port.postMessage({ type: "stop", id: share.id });
	} catch {
		// The host may already have disconnected.
	}
	share.port.disconnect();
}
function deadline(share, expires) {
	clearTimeout(share.timer);
	share.expires = expires;
	share.timer = setTimeout(() => stop(share), expires - Date.now());
}
function live(share) {
	if (Date.now() >= share.expires) stop(share);
	return share === current;
}

async function run(share, action) {
	const { tabId, documentId } = share;
	const tab = await chrome.tabs.get(tabId);
	if (!live(share) || !tab.active || tab.status !== "complete" || tab.pendingUrl || !eligible(URL.parse(tab.url)))
		return;
	if (documentId && tab.windowId !== share.windowId) return;
	share.windowId = tab.windowId;
	// Pin the document captured by the owner's offer, even if a reload races the tab events below.
	const [frame] = await chrome.scripting.executeScript({
		target: documentId ? { tabId, documentIds: [documentId] } : { tabId, frameIds: [0] },
		world: "ISOLATED",
		func: onPage,
		args: [action, DEMO, share.expires],
	});
	if (!live(share) || frame?.frameId !== 0 || !frame.documentId || (documentId && documentId !== frame.documentId))
		return;
	share.documentId = frame.documentId;
	return frame.result;
}

function valid(action) {
	if (!action || typeof action !== "object") return false;
	const size = Object.keys(action).length;
	if (action.kind === "read") return size === 1;
	if (action.kind === "scroll") return size === 2 && (action.direction === "up" || action.direction === "down");
	if (typeof action.ref !== "string" || !action.ref.length || action.ref.length > 64) return false;
	if (action.kind === "click") return size === 2;
	return action.kind === "fill" && size === 3 && typeof action.text === "string" && action.text.length <= 120;
}
async function receive(share, message) {
	if (!live(share)) return;
	if (message?.id !== share.id || message.type === "stop") return stop(share);
	const { type, expires, seq, action } = message;
	if (!share.granted) {
		const now = Date.now();
		if (type !== "grant" || !Number.isSafeInteger(expires) || expires <= now || expires > now + 30 * 60000)
			return stop(share);
		share.granted = true;
		deadline(share, expires);
		badge(share, "ON");
		return;
	}
	if (type !== "act" || share.busy || !Number.isSafeInteger(seq) || seq <= share.seq || !valid(action))
		return stop(share);
	share.seq = seq;
	share.busy = true;
	try {
		const answer = (await run(share, action)) ?? { kind: "manual" };
		if (!live(share)) return;
		share.port.postMessage({ type: "result", id: share.id, seq, answer });
		if (answer.kind === "manual") stop(share);
	} catch {
		stop(share);
	} finally {
		share.busy = false;
	}
}

async function offer(tabId) {
	if (current || !Number.isSafeInteger(tabId) || tabId < 0) return false;
	const share = { tabId, id: crypto.randomUUID(), seq: 0 };
	current = share;
	deadline(share, Date.now() + 60000);
	try {
		if ((await run(share, null))?.kind !== "done" || !live(share)) {
			stop(share);
			return false;
		}
		const port = chrome.runtime.connectNative("com.nothumanwork.chromelab");
		share.port = port;
		port.onDisconnect.addListener(() => {
			void chrome.runtime.lastError;
			stop(share);
		});
		port.onMessage.addListener((message) => receive(share, message));
		port.postMessage({ type: "offer", id: share.id, origin: DEMO });
		badge(share, "?");
		return true;
	} catch {
		stop(share);
		return false;
	}
}

chrome.runtime.onMessage.addListener((request, sender, reply) => {
	if (sender.id !== chrome.runtime.id || sender.tab || sender.url !== chrome.runtime.getURL("popup.html")) return;
	if (request.type === "offer") {
		offer(request.tabId).then((ok) => reply(ok ? "pending" : "blocked"));
		return true;
	}
	if (request.type === "stop") stop(current);
	reply(current ? (current.granted ? "shared" : "pending") : "idle");
});

function leave(tabId) {
	if (tabId === current?.tabId) stop(current);
}
chrome.tabs.onRemoved.addListener(leave);
chrome.tabs.onDetached.addListener(leave);
chrome.tabs.onReplaced.addListener((_, oldId) => leave(oldId));
chrome.tabs.onActivated.addListener(({ tabId }) => {
	if (tabId !== current?.tabId) stop(current);
});
chrome.windows.onFocusChanged.addListener((windowId) => {
	if (windowId !== chrome.windows.WINDOW_ID_NONE && windowId !== current?.windowId) stop(current);
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
	if (change.status === "loading" || change.url || change.discarded) leave(tabId);
});
