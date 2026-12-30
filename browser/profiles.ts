import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Browser } from "./browser.ts";
import { type Launch, launchChrome } from "./chrome.ts";
import { type Command, MAIN, type Profile, TEMP } from "./own.ts";

const VALID = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/;
const DIR_PREFIX = "profile-";

/** One pool for the Pi, never one per worker. Saved Chrome profiles and the session's opt-out from Default
 * survive reloads. The app has its own choice, so switching there doesn't change any conversation. */
export class Profiles {
	readonly #root: string;
	readonly #launch: (folder: string) => Launch;
	readonly #saved = new Map<string, Browser>();
	readonly #temporary = new Map<string, { browser: Browser; folder: string }>();
	readonly #publish: (state: Profile[]) => void;
	#changing = Promise.resolve();
	#closed = false;

	constructor(root: string, publish: (state: Profile[]) => void, launch: (folder: string) => Launch = launchChrome) {
		this.#root = root;
		this.#publish = publish;
		this.#launch = launch;
	}

	async load() {
		await mkdir(this.#root, { recursive: true, mode: 0o700 });
		this.#add(MAIN);
		for (const entry of await readdir(this.#root, { withFileTypes: true })) {
			if (!entry.isDirectory() || !entry.name.startsWith(DIR_PREFIX)) continue;
			const name = entry.name.slice(DIR_PREFIX.length);
			if (VALID.test(name) && name !== MAIN && name !== TEMP) this.#add(name);
		}
		const stored = await readFile(join(this.#root, "choices.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return "[]";
			throw error;
		});
		for (const [scope, name] of JSON.parse(stored)) {
			if (typeof scope === "string") this.#saved.get(name)?.join(scope);
		}
		this.#changed();
		return this;
	}

	#changed = () => {
		if (!this.#closed)
			this.#publish(
				[...this.#saved.values(), ...[...this.#temporary.values()].map((t) => t.browser)].map((b) => b.status),
			);
	};

	#add(name: string) {
		const browser = new Browser(name, this.#launch(join(this.#root, DIR_PREFIX + name)), this.#changed);
		this.#saved.set(name, browser);
		return browser;
	}

	/** The same default process and directory for every unassigned session, including newly created ones. */
	current(scope: string): Browser {
		return (
			this.#temporary.get(scope)?.browser ??
			[...this.#saved.values()].find((b) => b.has(scope)) ??
			this.#saved.get(MAIN)!
		);
	}

	command(scope: string, profile: string, command: Command) {
		const browser = this.current(scope);
		if (browser.name !== profile || this.#closed) throw new Error("This view's profile changed. Try again.");
		if (command.kind === "stop") browser.stop(scope);
		const run = this.#changing.then(async () => {
			if (this.#closed || this.current(scope) !== browser)
				throw new Error("This view's profile changed. Try again.");
			if (
				command.kind === "create" ||
				command.kind === "switch" ||
				command.kind === "temporary" ||
				(profile === TEMP && command.kind === "quit")
			) {
				await this.#choose(scope, command);
			} else {
				browser.join(scope);
				await browser.command(scope, command);
			}
		});
		this.#changing = run.catch(() => {});
		return run;
	}

	async #choose(scope: string, command: Command) {
		let next = this.#saved.get(MAIN)!;
		if (command.kind === "create") {
			const name = command.name.trim();
			if (!VALID.test(name))
				throw new Error("Start with a letter or number. Use only letters, numbers, spaces, _ and -.");
			if ([...this.#saved.keys(), TEMP].some((n) => n.toLowerCase() === name.toLowerCase()))
				throw new Error("Choose a different profile name.");
			await mkdir(join(this.#root, DIR_PREFIX + name), { mode: 0o700 });
			next = this.#add(name);
		} else if (command.kind === "switch") {
			const saved = this.#saved.get(command.name);
			if (!saved) throw new Error("Select a saved profile.");
			next = saved;
		}
		const previous = this.current(scope);
		previous.stop(scope);
		// Write only saved overrides. No URLs, tab contents or agent grants go into the catalog.
		if ((previous.name !== MAIN && previous.name !== TEMP) || next.name !== MAIN) {
			const choices = [...this.#saved.values()]
				.filter((b) => b.name !== MAIN)
				.flatMap((b) => b.status.seats.filter((s) => s.scope !== scope).map((s) => [s.scope, b.name]));
			if (next.name !== MAIN) choices.push([scope, next.name]);
			await writeFile(join(this.#root, "choices.tmp"), JSON.stringify(choices), { mode: 0o600 });
			await rename(join(this.#root, "choices.tmp"), join(this.#root, "choices.json"));
		}
		previous.leave(scope);
		const old = this.#temporary.get(scope);
		if (old) {
			this.#temporary.delete(scope);
			await old.browser.dispose();
			await rm(old.folder, { force: true, recursive: true, maxRetries: 3 });
		}
		if (command.kind === "temporary") {
			const folder = await mkdtemp(join(this.#root, "temporary-"));
			next = new Browser(TEMP, this.#launch(folder), this.#changed);
			this.#temporary.set(scope, { browser: next, folder });
		}
		next.join(scope);
		this.#changed();
	}

	async close() {
		this.#closed = true;
		await this.#changing;
		await Promise.all([...this.#saved.values()].map((b) => b.dispose()));
		await Promise.all(
			[...this.#temporary.values()].map(async ({ browser, folder }) => {
				await browser.dispose();
				await rm(folder, { force: true, recursive: true, maxRetries: 3 });
			}),
		);
	}
}
