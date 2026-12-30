// This pilot trusts only the offline fixture. DOM checks cannot identify every login or challenge on arbitrary sites.
export const DEMO = "http://127.0.0.1:8765";
export function eligible(url) {
	return url?.href === `${DEMO}/`;
}

// Chrome copies just this function into the top frame's isolated world. The offer probe returns no page content.
export function onPage(action, origin, expires) {
	const manual = { kind: "manual" };
	const retry = { kind: "retry" };
	const done = { kind: "done" };
	const { document, location, performance, innerWidth, innerHeight, NodeFilter } = window;
	const url = new URL(location.href);
	const body = document.body;
	if (
		window !== window.top ||
		window.origin !== origin ||
		url.href !== `${origin}/` ||
		document.visibilityState !== "visible" ||
		!body ||
		Date.now() >= expires ||
		performance.getEntriesByType("navigation")[0]?.responseStatus >= 400
	)
		return manual;

	if (document.querySelector('iframe,frame,object,embed,[data-sitekey],[id*="captcha" i],[class*="captcha" i]'))
		return manual;
	// Check password prompts as words, not the demo’s informational link to the 1Password store listing.
	const sensitive =
		/\bpassword|passcode|passkey|user[ -]?name|log[ -]?in|sign[ -]?in|captcha|verif(?:y|ication)|checking your browser|are you a robot|security (?:check|code)|unusual traffic|rate[ -]?limit|too many (?:requests|attempts)|one[ -]?time|\b(?:otp|2fa|mfa|pin|cvv|cvc)\b|credit card|card number|email address/i;
	for (const field of document.querySelectorAll('input,textarea,select,[contenteditable],[role="textbox"]')) {
		if (field.localName === "input" && !["text", "search"].includes(field.type)) return manual;
		const autocomplete = field.getAttribute("autocomplete");
		if (autocomplete && !/^(off|on)$/i.test(autocomplete)) return manual;
		const hint = [field.id, field.name, field.placeholder, field.getAttribute("aria-label")].join(" ");
		if (sensitive.test(hint) || /password|secret|token|credit|card|email|phone|address|account/i.test(hint))
			return manual;
	}

	// Hit-test the visible part of each box. Never use innerText, markup or values to derive text or labels.
	const hit = (rect) => {
		const left = Math.max(0, rect.left);
		const right = Math.min(innerWidth, rect.right);
		const top = Math.max(0, rect.top);
		const bottom = Math.min(innerHeight, rect.bottom);
		if (left >= right || top >= bottom) return null;
		return document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
	};
	const visible = (el) =>
		!el.isContentEditable &&
		!el.closest('[contenteditable],[hidden],[inert],[aria-hidden="true" i]') &&
		el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
	const labels = new Map();
	const words = [];
	const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
	const range = document.createRange();
	for (let node = walk.nextNode(); node; node = walk.nextNode()) {
		const el = node.parentElement;
		if (
			!el ||
			el.closest('input,textarea,select,datalist,output,script,style,noscript,[role="textbox"]') ||
			!visible(el)
		)
			continue;
		range.selectNodeContents(node);
		if (![...range.getClientRects()].some((box) => hit(box) === el)) continue;
		const word = node.data.trim();
		if (!word) continue;
		words.push(word);
		const label = el.closest("label,button");
		if (label) labels.set(label, `${labels.get(label) || ""} ${word}`.trim());
	}
	if (sensitive.test(document.title) || sensitive.test(words.join(" ")) || Date.now() >= expires) return manual;
	if (!action) {
		window.piDemo = { root: document.documentElement, refs: new Map() };
		return done;
	}
	if (window.piDemo?.root !== document.documentElement) return manual;
	const { refs } = window.piDemo;
	if (action.kind === "scroll") {
		window.scrollBy({ top: innerHeight * (action.direction === "down" ? 0.8 : -0.8), behavior: "instant" });
		return done;
	}
	const describe = (el) => {
		if (
			!el?.isConnected ||
			!el.matches("button[data-pi-demo],input[data-pi-demo],textarea[data-pi-demo]") ||
			el.closest('a, :disabled, [aria-disabled="true" i]') ||
			el.readOnly ||
			!visible(el) ||
			!el.contains(hit(el.getBoundingClientRect()))
		)
			return;
		const button = el.localName === "button";
		if (button && el.form && el.type !== "button") return;
		const role = button ? "button" : "textbox";
		const label = labels.get(button ? el : el.labels?.[0]) || (button ? "Button" : "Text field");
		return { role, label: label.slice(0, 160) };
	};
	if (action.kind === "read") {
		refs.clear();
		const controls = [];
		for (const el of body.querySelectorAll("[data-pi-demo]")) {
			const control = describe(el);
			if (!control) continue;
			const ref = crypto.randomUUID();
			refs.set(ref, { el, ...control, marker: el.dataset.piDemo, type: el.type });
			controls.push({ ref, ...control });
			if (controls.length === 64) break;
		}
		return { kind: "page", text: words.join("\n").slice(0, 12000), controls };
	}
	const prior = refs.get(action.ref);
	const now = describe(prior?.el);
	if (
		!now ||
		prior.role !== now.role ||
		prior.label !== now.label ||
		prior.marker !== prior.el.dataset.piDemo ||
		prior.type !== prior.el.type
	)
		return retry;
	if (Date.now() >= expires) return manual;
	if (action.kind === "click" && now.role === "button") prior.el.click();
	else if (action.kind === "fill" && now.role === "textbox") {
		if (prior.el.maxLength >= 0 && action.text.length > prior.el.maxLength) return retry;
		prior.el.value = action.text;
		prior.el.dispatchEvent(new window.Event("input", { bubbles: true }));
	} else return retry;
	return done;
}
