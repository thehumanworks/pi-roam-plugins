// Runs entirely in Chrome's isolated world in the top frame. Keep it self-contained: all arguments, including
// text, cross as data. The page cannot replace the isolated world's DOM methods or enumerate its element map.
import type { AgentAction, Answer } from "./own.ts";

export function onPage(action: AgentAction, origin: string, nonce: string): Answer {
	const manual = {
		kind: "manual",
		message:
			"Stop. Ask the owner to check Browser in Pi for a sign-in, verification or rate limit before sharing again.",
	} as const;
	const here = new URL(location.href);
	if (
		here.origin !== origin ||
		self.origin !== origin ||
		here.username ||
		here.password ||
		(globalThis as typeof globalThis & { privateLogin?: boolean }).privateLogin
	)
		return manual;
	const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
	if (navigation && [401, 403, 407, 429].includes(navigation.responseStatus)) return manual;
	const body = document.body;
	if (!body) return { kind: "retry", message: "The page is still loading. Read again." };
	const visible = (el: Element) => {
		const rect = el.getBoundingClientRect();
		return (
			rect.width > 0 && rect.height > 0 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
		);
	};
	const inView = (el: Element) => {
		const rect = el.getBoundingClientRect();
		return rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth && visible(el);
	};
	// No challenge interaction or password entry. This is a conservative handoff, not a secret detector.
	const privateFields =
		'input[type="password" i], [autocomplete~="username" i], [autocomplete*="password" i], [autocomplete*="one-time-code" i], [autocomplete*="cc-" i], iframe[src*="captcha" i], iframe[src*="challenges.cloudflare.com" i], [data-sitekey]';
	if (
		Array.from(document.querySelectorAll(privateFields)).some(visible) ||
		/verify (?:that )?you(?:'re| are) (?:a )?human|checking your browser|are you a robot|unusual traffic|complete the security check|too many requests/i.test(
			`${document.title}\n${body.innerText.slice(0, 2000)}`,
		)
	)
		return manual;
	if (action.kind === "navigate") {
		const next = new URL(action.url);
		if (next.origin !== origin || !/^https?:$/.test(next.protocol) || next.username || next.password) return manual;
		location.assign(next.href);
		return { kind: "done" };
	}
	if (action.kind === "scroll") {
		window.scrollBy({ top: innerHeight * (action.direction === "down" ? 0.8 : -0.8), behavior: "instant" });
		return { kind: "done" };
	}
	const world = globalThis as typeof globalThis & { browserRefs?: Map<string, HTMLElement> };
	const allowed = (el: HTMLElement) => {
		if (el.matches(':disabled, [aria-disabled="true"], [contenteditable]') || !inView(el)) return false;
		if (!(el instanceof HTMLElement)) return false;
		const anchor = el.closest("a");
		if (anchor)
			return (
				anchor.origin === origin &&
				/^https?:$/.test(anchor.protocol) &&
				!anchor.username &&
				!anchor.password &&
				!anchor.hasAttribute("download")
			);
		if (el instanceof HTMLInputElement)
			return ["search", "text", "checkbox", "radio", "button", "submit"].includes(el.type);
		return true;
	};
	if (action.kind === "read") {
		const refs = new Map<string, HTMLElement>();
		world.browserRefs = refs;
		const controls = [];
		for (const el of body.querySelectorAll<HTMLElement>(
			'a[href],button,input,textarea,[role="button"],[role="tab"],[role="checkbox"]',
		)) {
			if (!allowed(el)) continue;
			const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
			const label =
				el.getAttribute("aria-label") ||
				(field ? el.labels?.[0]?.innerText || el.placeholder : el.innerText) ||
				el.title;
			const role = el.getAttribute("role") || (field ? el.type : el.localName);
			const ref = `${nonce}:${refs.size + 1}`;
			controls.push({ ref, role: role.slice(0, 60), label: label.trim().slice(0, 160) });
			refs.set(ref, el);
			if (controls.length === 80) break;
		}
		// Only visible text nodes. In particular, never serialize markup, field values, editable text or URLs of links.
		const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		let text = "";
		for (let node = walk.nextNode(); node && text.length < 12000; node = walk.nextNode()) {
			const el = node.parentElement;
			if (!el || el.closest('input,textarea,select,script,style,noscript,[contenteditable],[aria-hidden="true"]'))
				continue;
			const value = node.textContent?.trim();
			if (!value || !inView(el)) continue;
			range.selectNodeContents(node);
			const box = range.getBoundingClientRect();
			if (box.height && box.bottom > 0 && box.top < innerHeight) text += `${value.slice(0, 12000)}\n`;
		}
		return {
			kind: "page",
			url: (origin + location.pathname).slice(0, 8192),
			title: document.title.slice(0, 256),
			text: text.slice(0, 12000).trim(),
			controls,
		};
	}
	const target = world.browserRefs?.get(action.ref);
	if (!target?.isConnected || !allowed(target))
		return { kind: "retry", message: "This control changed. Read the page again for current references." };
	if (action.kind === "click") {
		target.click();
		return { kind: "done" };
	}
	if (
		!(
			target instanceof HTMLTextAreaElement ||
			(target instanceof HTMLInputElement && ["text", "search"].includes(target.type))
		) ||
		target.readOnly
	) {
		return { kind: "retry", message: "Choose an editable text or search field." };
	}
	target.focus();
	target.value = action.text;
	target.dispatchEvent(new Event("input", { bubbles: true }));
	target.dispatchEvent(new Event("change", { bubbles: true }));
	if (action.submit && target.isConnected) target.form?.requestSubmit();
	return { kind: "done" };
}
