import { randomUUID } from "node:crypto";
import type { Chrome, ChromeEvent, Launch, Send, Target } from "./chrome.ts";
import { fillLogin } from "./login.ts";
import {
	type AgentAction,
	type Answer,
	type Command,
	type Grant,
	type Input,
	type LoginRequest,
	type LoginResult,
	type Profile,
	type Seat,
	type Size,
	type Tab,
	TEMP,
} from "./own.ts";
import { onPage } from "./page.ts";
import { loginOrigin, siteOf, webAddress } from "./sites.ts";
import { Surface } from "./surface.ts";

const UNSHARED: Answer = {
	kind: "manual",
	message:
		"Ask the owner to open + → Browser in this session, visit the site and choose Share site. Do not try another access path.",
};
const RETRY: Answer = {
	kind: "retry",
	message: "The tab changed or Chrome was busy. Read again before taking any further action.",
};
export const SHARE_MS = 30 * 60_000;

/** One target connection. A tab's identity is independent of its order in Chrome or its title. */
class Page {
	readonly send: Send;
	readonly session: string;
	readonly surface: Surface;
	constructor(chrome: Chrome, session: string) {
		this.session = session;
		this.send = (method, params) => chrome.send(method, params, session);
		this.surface = new Surface(this.send);
	}

	async history(delta: number) {
		const { currentIndex, entries } = await this.send<{ currentIndex: number; entries: { id: number }[] }>(
			"Page.getNavigationHistory",
		);
		const entry = entries[currentIndex + delta];
		if (entry) await this.send("Page.navigateToHistoryEntry", { entryId: entry.id });
	}

	async input(input: Input) {
		if (input.kind === "text") return this.send("Input.insertText", { text: input.text });
		if (input.kind === "key") {
			const key = input.key;
			const code = {
				Backspace: 8,
				Tab: 9,
				Enter: 13,
				Escape: 27,
				ArrowLeft: 37,
				ArrowUp: 38,
				ArrowRight: 39,
				ArrowDown: 40,
				Delete: 46,
			}[key];
			const args = { key, code: key, windowsVirtualKeyCode: code };
			await this.send("Input.dispatchKeyEvent", {
				type: "keyDown",
				...args,
				...(key === "Enter" ? { text: "\r" } : {}),
			});
			return this.send("Input.dispatchKeyEvent", { type: "keyUp", ...args });
		}
		// The pane sets the CSS viewport. Don't force an extra layout round trip on every scroll or move.
		const size = this.surface.size;
		const view = size
			? { clientWidth: size.width, clientHeight: size.height }
			: (
					await this.send<{
						cssVisualViewport: { clientWidth: number; clientHeight: number };
					}>("Page.getLayoutMetrics")
				).cssVisualViewport;
		const point = { x: input.x * view.clientWidth, y: input.y * view.clientHeight };
		if (input.kind === "move") return this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
		if (input.kind === "wheel")
			return this.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: input.delta });
		const args = { ...point, button: "left", clickCount: 1 };
		await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...args });
		return this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...args });
	}

	/** Bind fixed functions to the current top document, never the next navigation. The function also
	 * checks the origin inside the document in case the page changed during creation of the world. */
	async world(origin: string, permitted: () => boolean) {
		const {
			frameTree: { frame },
		} = await this.send<{ frameTree: { frame: { id: string; url: string; unreachableUrl?: string } } }>(
			"Page.getFrameTree",
		);
		if (frame.unreachableUrl || siteOf(frame.url) !== origin || !permitted()) return;
		const { executionContextId } = await this.send<{ executionContextId: number }>("Page.createIsolatedWorld", {
			frameId: frame.id,
			worldName: "nothumanwork.browser",
		});
		if (permitted()) return executionContextId;
	}

	async fill(origin: string, username: string, password: string, permitted: () => boolean): Promise<LoginResult> {
		const executionContextId = await this.world(origin, permitted);
		if (!executionContextId || !permitted()) return "unsafe";
		const { result } = await this.send<{ result: { value?: boolean } }>("Runtime.callFunctionOn", {
			executionContextId,
			functionDeclaration: fillLogin.toString(),
			returnByValue: true,
			arguments: [{ value: origin }, { value: username }, { value: password }],
		});
		return result.value === true ? "filled" : "noForm";
	}

	async act(action: AgentAction, grant: Grant, permitted: () => boolean): Promise<Answer> {
		const executionContextId = await this.world(grant.origin, permitted);
		if (!executionContextId || !permitted()) return UNSHARED;
		const { result, exceptionDetails } = await this.send<{ result: { value?: Answer }; exceptionDetails?: unknown }>(
			"Runtime.callFunctionOn",
			{
				executionContextId,
				functionDeclaration: onPage.toString(),
				returnByValue: true,
				arguments: [{ value: action }, { value: grant.origin }, { value: randomUUID().slice(0, 8) }],
			},
		);
		return exceptionDetails || !result.value ? RETRY : result.value;
	}
}

/** One Chrome process per profile. Each session steers its own selected tab, not the frontmost Chrome tab. */
export class Browser {
	readonly name: string;
	readonly #launch: Launch;
	readonly #changed: () => void;
	readonly #tabs = new Map<string, Tab>();
	readonly #surfaces = new Map<string, Surface>();
	readonly #pages = new Map<string, Promise<Page>>();
	readonly #seats = new Map<string, Seat>();
	readonly #refs = new WeakMap<Grant, Set<string>>();
	readonly #timers = new Map<string, NodeJS.Timeout>();
	#chrome?: Chrome;
	#refresh?: NodeJS.Timeout;
	#queue = Promise.resolve();
	#disposed = false;

	constructor(name: string, launch: Launch, changed: () => void) {
		this.name = name;
		this.#launch = launch;
		this.#changed = changed;
	}

	get status(): Profile {
		return {
			name: this.name,
			running: !!this.#chrome,
			tabs: [...this.#tabs.values()],
			seats: [...this.#seats.values()],
		};
	}

	has(scope: string) {
		return this.#seats.has(scope);
	}
	join(scope: string) {
		if (!this.has(scope)) this.#select(scope, "");
	}
	leave(scope: string) {
		this.stop(scope);
		this.#seats.delete(scope);
	}
	stop(scope: string, paused = false) {
		const seat = this.#seats.get(scope);
		if (!seat || (!seat.grant && seat.paused === paused)) return;
		clearTimeout(this.#timers.get(scope));
		this.#timers.delete(scope);
		this.#seats.set(scope, { ...seat, grant: null, paused });
		this.#changed();
	}

	// Order writes and launches across views. A failed operation doesn't poison the next one.
	#order<T>(run: () => Promise<T>): Promise<T> {
		const next = this.#queue.then(() => {
			if (this.#disposed) throw new Error("Browser is closing.");
			return run();
		});
		this.#queue = next.then(
			() => {},
			() => {},
		);
		return next;
	}

	#select(scope: string, id: string) {
		if (id === this.#seats.get(scope)?.selected) return;
		this.stop(scope);
		this.#seats.set(scope, { scope, selected: id, grant: null, paused: false });
		this.#changed();
	}

	#event({ method, params, sessionId }: ChromeEvent) {
		if (method === "Page.screencastFrame" && sessionId && params.data && typeof params.sessionId === "number") {
			this.#surfaces.get(sessionId)?.paint(params.data, params.sessionId);
			return;
		}
		const target = params.targetInfo;
		if (target && target.type === "page" && !target.subtype) {
			const { targetId: id, url, title } = target;
			const old = this.#tabs.get(id);
			if (old?.url === url && old.title === title) return;
			// Don't replay a stale image under the new site's address, even if the next frame is slow.
			if (old && webAddress(old.url)?.origin !== webAddress(url)?.origin) {
				void this.#pages
					.get(id)
					?.then((page) => page.surface.stop())
					.catch(() => {});
			}
			this.#tabs.set(id, { id, url: url.slice(0, 8192), title: title.slice(0, 256) });
			for (const seat of this.#seats.values()) {
				if (seat.selected === id && seat.grant && siteOf(url) !== seat.grant.origin) this.stop(seat.scope, true);
			}
		} else if (method === "Target.targetDestroyed" && params.targetId) {
			this.#tabs.delete(params.targetId);
			const page = this.#pages.get(params.targetId);
			void page
				?.then(({ session, surface }) => {
					surface.stop(true);
					this.#surfaces.delete(session);
				})
				.catch(() => {});
			this.#pages.delete(params.targetId);
			for (const seat of this.#seats.values()) if (seat.selected === params.targetId) this.#select(seat.scope, "");
		} else if (method === "Target.detachedFromTarget") {
			for (const [tab, pending] of this.#pages)
				void pending
					.then((page) => {
						if (page.session === params.sessionId && this.#pages.get(tab) === pending) {
							page.surface.stop(true);
							this.#surfaces.delete(page.session);
							this.#pages.delete(tab);
						}
					})
					.catch(() => {});
			return;
		} else return;
		this.#changed();
	}

	// Chrome sends targetInfoChanged at navigation, but may not send it for the final title.
	#refreshTitles(chrome: Chrome) {
		this.#refresh = setTimeout(async () => {
			if (chrome !== this.#chrome) return;
			try {
				const { targetInfos } = await chrome.send<{ targetInfos: Target[] }>("Target.getTargets", {
					filter: [{ type: "page" }],
				});
				for (const targetInfo of targetInfos) {
					if (chrome === this.#chrome && this.#tabs.get(targetInfo.targetId)?.url === targetInfo.url)
						this.#event({ method: "Target.targetInfoChanged", params: { targetInfo } });
				}
			} catch {
				/* A busy window can wait for the next refresh. */
			}
			if (chrome === this.#chrome) this.#refreshTitles(chrome);
		}, 1000);
	}

	async #start() {
		const chrome = await this.#launch(
			(event) => {
				if (this.#chrome === chrome) this.#event(event);
			},
			() => {
				if (this.#chrome === chrome) this.#reset();
			},
		);
		this.#chrome = chrome;
		try {
			// No invisible downloads to the server user's Downloads folder.
			await chrome.send("Browser.setDownloadBehavior", { behavior: "deny" });
			await chrome.send("Target.setDiscoverTargets", { discover: true, filter: [{ type: "page" }] });
			this.#refreshTitles(chrome);
			this.#changed();
			return chrome;
		} catch (error) {
			await chrome.close();
			throw error;
		}
	}

	#reset() {
		clearTimeout(this.#refresh);
		this.#chrome = undefined;
		this.#tabs.clear();
		this.#pages.clear();
		for (const surface of this.#surfaces.values()) surface.stop(true);
		this.#surfaces.clear();
		for (const scope of this.#seats.keys()) this.#select(scope, "");
		this.#changed();
	}

	async #attach(scope: string, tab: string) {
		const chrome = this.#chrome;
		if (!chrome || tab !== this.#seats.get(scope)?.selected || !this.#tabs.has(tab))
			throw new Error("Select an open tab first.");
		let pending = this.#pages.get(tab);
		if (!pending) {
			pending = chrome
				.send<{ sessionId: string }>("Target.attachToTarget", { targetId: tab, flatten: true })
				.then(({ sessionId }) => {
					if (this.#chrome !== chrome || !this.#tabs.has(tab)) throw new Error("The tab closed.");
					const page = new Page(chrome, sessionId);
					this.#surfaces.set(sessionId, page.surface);
					return page;
				});
			this.#pages.set(tab, pending);
		}
		try {
			return await pending;
		} catch (error) {
			if (pending === this.#pages.get(tab)) this.#pages.delete(tab);
			throw error;
		}
	}

	command(scope: string, command: Command) {
		if (command.kind === "stop") this.stop(scope);
		return this.#order(async () => {
			if (!this.has(scope)) throw new Error("The profile changed.");
			if (command.kind === "stop") {
				this.stop(scope);
				return;
			}
			if (command.kind === "quit") {
				await this.#chrome?.close();
				this.#reset();
				return;
			}
			const address = "url" in command && command.url !== undefined ? webAddress(command.url)?.href : undefined;
			if ("url" in command && command.url !== undefined && !address)
				throw new Error("Use an HTTP or HTTPS address without credentials.");
			if (command.kind === "open") {
				const started = !this.#chrome;
				const chrome = this.#chrome ?? (await this.#start());
				const blank = started ? [...this.#tabs.values()].find((t) => t.url === "about:blank") : undefined;
				if (blank) {
					this.#select(scope, blank.id);
					if (address) await this.#go(scope, blank.id, address);
				} else {
					const { targetId } = await chrome.send<{ targetId: string }>("Target.createTarget", {
						url: address ?? "about:blank",
						newWindow: true,
					});
					this.#select(scope, targetId);
				}
				return;
			}
			if (!("tab" in command) || !this.#chrome || !this.#tabs.has(command.tab))
				throw new Error("This tab has closed.");
			const tab = command.tab;
			const seat = this.#seats.get(scope)!;
			switch (command.kind) {
				case "select":
					await this.#chrome.send("Target.activateTarget", { targetId: tab });
					this.#select(scope, tab);
					break;
				case "revoke":
					for (const other of this.#seats.values())
						if (other.selected === tab && other.grant) this.stop(other.scope);
					break;
				case "close":
					await this.#chrome.send("Target.closeTarget", { targetId: tab });
					break;
				case "go":
					await this.#go(scope, tab, address!);
					break;
				case "back":
				case "forward":
					await (await this.#attach(scope, tab)).history(command.kind === "back" ? -1 : 1);
					break;
				case "reload":
					await (await this.#attach(scope, tab)).send("Page.reload");
					break;
				case "share": {
					if (!scope || tab !== seat.selected || siteOf(this.#tabs.get(tab)!.url) !== command.origin)
						throw new Error("Select a web page in a session before sharing it.");
					for (const other of this.#seats.values())
						if (other !== seat && other.selected === tab && other.grant)
							throw new Error("This tab is shared in another session. Open a new tab here.");
					this.stop(scope);
					this.#seats.set(scope, {
						...seat,
						paused: false,
						grant: { origin: command.origin, expires: Date.now() + SHARE_MS },
					});
					this.#timers.set(
						scope,
						setTimeout(() => this.stop(scope), SHARE_MS),
					);
					this.#changed();
					break;
				}
			}
		});
	}

	async #go(scope: string, tab: string, url: string) {
		const page = await this.#attach(scope, tab);
		const { errorText } = await page.send<{ errorText?: string }>("Page.navigate", { url });
		if (errorText) throw new Error(`Chrome: ${errorText}`);
	}

	async #webPage(scope: string, tab: string, origin: string) {
		if (webAddress(this.#tabs.get(tab)?.url ?? "")?.origin !== origin) throw new Error("The tab changed. Try again.");
		const page = await this.#attach(scope, tab);
		if (webAddress(this.#tabs.get(tab)?.url ?? "")?.origin !== origin) throw new Error("The tab changed. Try again.");
		return page;
	}

	async frame(
		scope: string,
		tab: string,
		origin: string,
		previous: string,
		size?: Size,
	): Promise<{ version: string; jpeg?: string }> {
		const page = await this.#webPage(scope, tab, origin);
		const result = await page.surface.next(previous, size);
		if (tab !== this.#seats.get(scope)?.selected || webAddress(this.#tabs.get(tab)?.url ?? "")?.origin !== origin)
			return { version: previous };
		return result;
	}

	input(scope: string, tab: string, origin: string, input: Input) {
		return this.#order(async () => {
			await (await this.#webPage(scope, tab, origin)).input(input);
		});
	}

	/** Hold the same queue as share, revoke and agent actions until the private operation finishes. */
	login(
		scope: string,
		{ profile, tab, origin }: LoginRequest,
		use: (fill: (username: string, password: string) => Promise<LoginResult>) => Promise<LoginResult>,
	) {
		const matches = () =>
			!this.#disposed &&
			profile !== TEMP &&
			profile === this.name &&
			this.#seats.get(scope)?.selected === tab &&
			loginOrigin(this.#tabs.get(tab)?.url ?? "") === origin;
		const shared = () => [...this.#seats.values()].some((seat) => seat.selected === tab && seat.grant);
		return this.#order<LoginResult>(async () => {
			if (!matches()) return "unsafe";
			if (shared()) return "shared";
			return use(async (username, password) => {
				if (!matches() || shared()) return "unsafe";
				const page = await this.#webPage(scope, tab, origin);
				return page.fill(origin, username, password, () => matches() && !shared());
			});
		});
	}

	async agent(scope: string, action: AgentAction, signal?: AbortSignal): Promise<Answer> {
		const seat = this.#seats.get(scope);
		const grant = seat?.grant;
		const permitted = () =>
			!!grant &&
			grant === this.#seats.get(scope)?.grant &&
			Date.now() < grant.expires &&
			!signal?.aborted &&
			!this.#disposed;
		if (!grant || !permitted()) return UNSHARED;
		if (action.kind === "navigate" && siteOf(action.url) !== grant.origin)
			return {
				kind: "manual",
				message: "Only the shared origin is allowed. Ask the owner to open and share the new site.",
			};
		return this.#order(async () => {
			if (!permitted()) return UNSHARED;
			// A stopped grant's refs must not work after the same tab is shared again, even on the same site.
			if ("ref" in action && !this.#refs.get(grant)?.has(action.ref)) return RETRY;
			try {
				const answer = await (await this.#webPage(scope, seat.selected, grant.origin)).act(
					action,
					grant,
					permitted,
				);
				if (!permitted()) return UNSHARED;
				if (answer.kind === "manual") this.stop(scope, true);
				if (answer.kind === "page") this.#refs.set(grant, new Set(answer.controls.map((c) => c.ref)));
				return answer;
			} catch {
				return permitted() ? RETRY : UNSHARED;
			}
		});
	}

	async dispose() {
		this.#disposed = true;
		for (const scope of this.#seats.keys()) this.stop(scope);
		await this.#queue;
		await this.#chrome?.close();
	}
}
