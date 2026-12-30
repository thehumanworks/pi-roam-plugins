import { eligible } from "./page.js";

const button = document.querySelector("button");
const status = document.querySelector("p");
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const url = URL.parse(tab?.url);
document.querySelector("#origin").textContent = !url
	? "Origin unavailable"
	: url.origin !== "null"
		? url.origin
		: url.protocol + (url.host ? `//${url.host}` : "");

const messages = {
	idle: "You’ll need to approve in Pi before Pi can read visible text, scroll or use marked demo controls.",
	pending: "Approve this tab in Pi within 60 seconds. Pi has no access while it waits.",
	shared: "Pi can read visible text, scroll and use marked demo controls. Switching tabs ends access.",
	blocked: "Can’t share this page. Check the offline demo and the connection to Pi.",
	manual: "Our checks cover only the offline demo. Use other sites, the Chrome Web Store and sign-ins manually.",
};
let timer;
let sharing = false;
let latest = 0;
async function update(type) {
	clearTimeout(timer);
	const request = ++latest;
	const state = await chrome.runtime.sendMessage({ type, tabId: tab?.id }).catch(() => "blocked");
	if (request !== latest) return;
	sharing = state === "pending" || state === "shared";
	const text = messages[sharing || eligible(url) ? state : "manual"];
	if (status.textContent !== text) status.textContent = text;
	button.disabled = !sharing && !eligible(url);
	button.classList.toggle("stop", sharing);
	button.textContent = sharing ? "Stop sharing" : "Share this tab";
	if (sharing) timer = setTimeout(() => update("status"), 1000);
}
button.addEventListener("click", () => {
	button.disabled = true;
	update(sharing ? "stop" : "offer");
});
await update("status");
button.focus();
