import type { Send } from "./chrome.ts";
import type { Size } from "./own.ts";

const JPEG = { format: "jpeg", quality: 90 };

// Honor high-density screens without exceeding the previous maximum frame area.
function density({ width, height, scale = 1 }: Size) {
	return Math.min(scale, Math.sqrt((1920 * 1440) / (width * height)));
}

/** The offscreen page is sized to the Pi pane. Chrome paints only changes. Pump one frame per client request,
 * not a queue of obsolete images when a phone is slow. Stop rendering when the last viewer leaves. */
export class Surface {
	readonly #send: Send;
	readonly #viewers = new Set<() => void>();
	#last?: { version: string; jpeg: string };
	#size?: Size;
	#version = 0;
	#running = false;
	#idle?: NodeJS.Timeout;
	#acks: number[] = [];
	#sizing = Promise.resolve();
	#closed = false;

	constructor(send: Send) {
		this.#send = send;
	}

	/** Input stays in CSS coordinates, even when the screencast has more pixels. */
	get size() {
		return this.#size;
	}

	paint(jpeg: string, ack: number) {
		if (!this.#running) return;
		this.#acks.push(ack);
		this.#last = { jpeg, version: String(++this.#version) };
		for (const wake of this.#viewers) wake();
	}

	async #start(size?: Size) {
		if (this.#closed) throw new Error("This tab has closed.");
		if (
			size &&
			(size.width !== this.#size?.width || size.height !== this.#size?.height || size.scale !== this.#size?.scale)
		) {
			// A busy screencast can exhaust Chrome's frame credit during a resize. On static pages
			// that leaves the old layout on screen indefinitely. Flush the old stream first.
			if (this.#running) this.stop();
			const { width, height } = size;
			const deviceScaleFactor = density(size);
			await this.#send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });
			this.#size = size;
		}
		if (this.#running || this.#closed) return;
		this.#running = true;
		try {
			const view = this.#size;
			const bounds = view && {
				maxWidth: Math.round(view.width * density(view)),
				maxHeight: Math.round(view.height * density(view)),
			};
			await this.#send("Page.startScreencast", { ...JPEG, ...bounds });
		} catch (error) {
			this.#running = false;
			throw error;
		}
	}

	async next(previous: string, size?: Size): Promise<{ version: string; jpeg?: string }> {
		clearTimeout(this.#idle);
		const started = this.#sizing.then(() => this.#start(size));
		this.#sizing = started.catch(() => {});
		await started;
		if (this.#closed) throw new Error("This tab has closed.");
		this.#idle = setTimeout(() => this.stop(), 3500);
		for (const sessionId of this.#acks.splice(0))
			void this.#send("Page.screencastFrameAck", { sessionId }).catch(() => {});
		if (!this.#last || this.#last.version === previous) {
			await new Promise<void>((resolve) => {
				const wake = () => {
					clearTimeout(timer);
					this.#viewers.delete(wake);
					resolve();
				};
				const timer = setTimeout(wake, this.#last ? 700 : 120);
				this.#viewers.add(wake);
			});
		}
		// Chrome doesn't always emit a first paint when a static tab becomes visible again. Take one
		// still in that case only, never for ordinary long polls on an unchanged page.
		if (!this.#last && this.#running && !this.#closed) {
			const expected = this.#size;
			const { data } = await this.#send<{ data: string }>("Page.captureScreenshot", JPEG);
			if (!this.#last && this.#running && this.#size === expected)
				this.#last = { jpeg: data, version: String(++this.#version) };
		}
		return this.#last && previous !== this.#last.version ? this.#last : { version: previous };
	}

	stop(closed = false) {
		if (closed) this.#closed = true;
		clearTimeout(this.#idle);
		this.#last = undefined;
		this.#acks = [];
		for (const wake of this.#viewers) wake();
		if (this.#running && !closed) void this.#send("Page.stopScreencast").catch(() => {});
		this.#running = false;
	}
}
