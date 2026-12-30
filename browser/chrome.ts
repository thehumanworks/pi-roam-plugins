// Chrome's DevTools pipe: two inherited file descriptors, no listening socket or reusable debugger address.
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

export type Target = { targetId: string; type: string; url: string; title: string; subtype?: string };
export type ChromeEvent = {
	method: string;
	sessionId?: string;
	params: { targetInfo?: Target; targetId?: string; sessionId?: string | number; data?: string };
};
export type Send = <T = unknown>(method: string, params?: object, sessionId?: string) => Promise<T>;
export type Chrome = { send: Send; close(): Promise<void> };
export type Launch = (event: (event: ChromeEvent) => void, ended: () => void) => Promise<Chrome>;

export async function findChrome(): Promise<string> {
	const app = "Google Chrome.app/Contents/MacOS/Google Chrome";
	const candidates = process.env.PI_BROWSER_CHROME
		? [process.env.PI_BROWSER_CHROME]
		: [
				join("/Applications", app),
				join(homedir(), "Applications", app),
				"/usr/bin/google-chrome-stable",
				"/usr/bin/google-chrome",
				"/usr/bin/chromium",
				"/usr/bin/chromium-browser",
				...[process.env.PROGRAMFILES, process.env.LOCALAPPDATA].flatMap((base) =>
					base ? [join(base, "Google", "Chrome", "Application", "chrome.exe")] : [],
				),
			];
	for (const bin of candidates) {
		try {
			await access(bin, constants.X_OK);
			return bin;
		} catch {
			/* Try the next installation. */
		}
	}
	throw new Error("Install Google Chrome on the Pi server or set PI_BROWSER_CHROME to its executable.");
}

/** Every tab renders in Pi. No visible desktop window, including on the first launch. */
export function chromeArguments(profile: string) {
	return [
		`--user-data-dir=${profile}`,
		"--remote-debugging-pipe",
		"--headless=new",
		// Chrome streams at the compositor's scale, not the emulated page's devicePixelRatio.
		"--force-device-scale-factor=2",
		// Keep a usable CSS viewport until the first viewer supplies its own dimensions.
		"--window-size=800,600",
		"--no-first-run",
		"--no-default-browser-check",
		"about:blank",
	];
}

/** Never attach to a person's ordinary profile. Chrome persists cookies and other site data. */
export function launchChrome(profile: string, executable?: string): Launch {
	return async (event, ended) => {
		const bin = executable ?? (await findChrome());
		await mkdir(profile, { mode: 0o700, recursive: true });
		const child = spawn(bin, chromeArguments(profile), { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
		const input = child.stdio[3] as Writable;
		const output = child.stdio[4] as Readable;
		let serial = 0;
		let closed = false;
		const exited = Promise.withResolvers<void>();
		const pending = new Map<number, (value: unknown, error?: string) => void>();
		const disconnect = () => {
			if (closed) return;
			closed = true;
			for (const settle of pending.values())
				settle(null, "Chrome disconnected. Close any other window using this Pi profile, then reopen Browser.");
			ended();
		};
		const stop = () => {
			disconnect();
			if (child.exitCode === null && child.signalCode === null) child.kill();
		};
		child.once("error", disconnect);
		child.once("exit", disconnect);
		child.once("close", () => {
			disconnect();
			exited.resolve();
		});
		input.on("error", stop);
		output.on("error", stop);
		// Each UTF-8 message ends with NUL. A pipe read may contain several, or only part of one.
		let tail = "";
		output.setEncoding("utf8");
		output.on("data", (chunk: string) => {
			if (closed) return;
			const messages = (tail + chunk).split("\0");
			tail = messages.pop() ?? "";
			if (tail.length > 32 * 1024 * 1024) return stop();
			for (const line of messages) {
				let message: ChromeEvent & { id?: number; result?: unknown; error?: unknown };
				try {
					message = JSON.parse(line);
				} catch {
					return stop();
				}
				if (message.id === undefined) event(message);
				else
					pending.get(message.id)?.(
						message.result,
						message.error ? "Chrome could not complete that action. Check the selected tab." : undefined,
					);
			}
		});
		const send: Send = <T>(method: string, params: object = {}, sessionId?: string) =>
			new Promise<T>((resolve, reject) => {
				if (closed) return reject(new Error("Chrome is closed."));
				const id = ++serial;
				const timer = setTimeout(() => {
					pending.delete(id);
					reject(new Error(`Chrome did not answer ${method}. Reload the tab and try again.`));
				}, 12000);
				pending.set(id, (result, error) => {
					clearTimeout(timer);
					pending.delete(id);
					if (error) reject(new Error(error));
					else resolve(result as T);
				});
				input.write(`${JSON.stringify({ id, sessionId, method, params })}\0`);
			});
		return {
			send,
			async close() {
				// Browser.close flushes the profile. A stuck Chrome must not outlive a plugin unload.
				if (!closed) void send("Browser.close").catch(() => {});
				const timeout = setTimeout(stop, 4000);
				const force = setTimeout(() => child.kill("SIGKILL"), 6000);
				try {
					await exited.promise;
				} finally {
					clearTimeout(timeout);
					clearTimeout(force);
				}
			},
		};
	};
}
