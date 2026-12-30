// Runs in an isolated world of one top-level document. Do not import helpers: Chrome receives the function,
// with the expected origin and the values passed separately as data. Never read the page's existing values.
export function fillLogin(origin: string, username: string, password: string): boolean {
	if (!isSecureContext || window !== top || location.origin !== origin || self.origin !== origin) return false;
	const eligible = (field: HTMLInputElement) => {
		const rect = field.getBoundingClientRect();
		return (
			field.isConnected &&
			!field.matches(":disabled, [readonly]") &&
			field.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
			rect.width > 0 &&
			rect.height > 0 &&
			rect.bottom > 0 &&
			rect.right > 0 &&
			rect.top < innerHeight &&
			rect.left < innerWidth
		);
	};
	const fields = Array.from(document.querySelectorAll("input")).filter(eligible);
	const passwords = fields.filter((f) => f.type === "password");
	const field = passwords[0];
	if (!field || passwords.length !== 1 || /new-password/i.test(field.autocomplete)) return false;
	const form = field.form;
	if (form) {
		// Read the attributes, not form.action or form.method: controls can have either name.
		const action = new URL(form.getAttribute("action") || location.href, document.baseURI);
		if (
			action.origin !== origin ||
			form.getAttribute("method")?.toLowerCase() !== "post" ||
			Array.from(form.elements).some((el) => el.hasAttribute("formaction") || el.hasAttribute("formmethod"))
		)
			return false;
	}
	const names = fields.filter(
		(f) =>
			f.form === form && ["email", "text"].includes(f.type) && !/(one-time-code|cc-|password)/i.test(f.autocomplete),
	);
	const identified = names.filter((f) => f.type === "email" || /username|email/i.test(f.autocomplete));
	const name = identified.length === 1 ? identified[0] : form && names.length === 1 ? names[0] : undefined;
	if (names.length && !name) return false;
	// Even if the site subsequently reveals or removes the password field, do not share this document.
	(globalThis as typeof globalThis & { privateLogin?: boolean }).privateLogin = true;
	if (name) name.value = username;
	field.value = password;
	for (const input of [name, field]) {
		if (!input) continue;
		input.dispatchEvent(new Event("input", { bubbles: true }));
		input.dispatchEvent(new Event("change", { bubbles: true }));
	}
	return true;
}
