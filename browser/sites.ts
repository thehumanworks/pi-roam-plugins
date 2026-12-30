/** Only plain web addresses, never a browser command, file or script, even when handed a full URL. */
export function webAddress(text: string): URL | undefined {
	const url = URL.parse(text);
	if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return;
	return url;
}

/** The owner's address bar also accepts hostnames, localhost ports and searches. */
export function addressBar(input: string): string | undefined {
	const text = input.trim();
	if (!text) return;
	if (/^[a-z][\w+.-]*:/i.test(text) && !/^[\w.-]+:\d+(?:[/?#]|$)/.test(text)) return webAddress(text)?.href;
	if (/\s/.test(text) || !/^(?:localhost\b|\[|[^/]*[.:])/i.test(text)) {
		return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
	}
	const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/?#]|$)/i.test(text);
	return webAddress(`${local ? "http" : "https"}://${text}`)?.href;
}

/** Never share extension management, the store or the password manager with agents. */
export function siteOf(text: string): string | undefined {
	const url = webAddress(text);
	if (!url) return;
	const host = url.hostname.replace(/\.$/, "");
	if (/^(chromewebstore|chrome|passwords)\.google\.com$/.test(host) || /(^|\.)1password\.(com|ca|eu)$/.test(host))
		return;
	return url.origin;
}

/** Loopback is a secure context for local development. Never store or send passwords over ordinary HTTP. */
export function loginOrigin(text: string) {
	const origin = siteOf(text);
	if (!origin) return;
	const { protocol, hostname } = new URL(origin);
	if (protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(hostname)) return origin;
}
