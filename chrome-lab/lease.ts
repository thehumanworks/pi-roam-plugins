import { checkValue, int, lit, obj, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { type Action, Answer, DEMO, type State } from "./own.ts";

const Id = str({ min: 36, max: 36 });
const Incoming = union([
	obj({ type: lit("offer"), id: Id, origin: lit(DEMO) }),
	obj({ type: lit("result"), id: Id, seq: int({ min: 1 }), answer: Answer }),
	obj({ type: lit("stop"), id: Id }),
	obj({ type: lit("end") }),
]);
export const available: State = { occupied: false, phase: "idle", offer: "", expires: 0 };
export const manual = { kind: "manual" } as const;
const MAX_MESSAGE = 128 * 1024;

/** Native messaging uses little-endian length prefixes in the ARM64 guest, not line breaks. */
export function encode(message: unknown) {
	const body = Buffer.from(JSON.stringify(message));
	if (body.byteLength > MAX_MESSAGE) throw new Error("Invalid message size");
	const size = Buffer.alloc(4);
	size.writeUInt32LE(body.byteLength);
	return Buffer.concat([size, body]);
}
export function decode(receive: (message: unknown) => void) {
	const utf8 = new TextDecoder("utf-8", { fatal: true });
	let pending = Buffer.alloc(0);
	return (chunk: Buffer) => {
		pending = Buffer.concat([pending, chunk]);
		while (pending.length >= 4) {
			const n = pending.readUInt32LE();
			if (n === 0 || n > MAX_MESSAGE) throw new Error("Invalid message size");
			if (pending.length < n + 4) return;
			const body = utf8.decode(pending.subarray(4, n + 4));
			pending = pending.subarray(n + 4);
			receive(JSON.parse(body));
		}
	};
}

/** One active, owner-watched demo. Neither the agent nor the extension selects a Pi session. */
export class Lease {
	readonly scope: string;
	readonly #send: (message: unknown) => void;
	readonly #publish: (state: State) => void;
	#seq = 0;
	#now: State = { ...available, occupied: true };
	#timer?: NodeJS.Timeout;
	#waiting?: (answer: Answer) => void;
	#closed = false;
	constructor(scope: string, send: (message: unknown) => void, publish: (state: State) => void) {
		this.scope = scope;
		this.#send = send;
		this.#publish = publish;
	}
	#set(phase: State["phase"], offer = "", expires = 0) {
		clearTimeout(this.#timer);
		this.#now = { occupied: true, phase, offer, expires };
		if (expires) this.#timer = setTimeout(() => this.stop(), Math.max(0, expires - Date.now())).unref();
		this.#publish(this.#now);
	}
	stop(notify = true) {
		const { offer } = this.#now;
		if (!offer) return;
		this.#set("idle");
		this.#waiting?.(manual);
		if (notify) this.#send({ type: "stop", id: offer });
	}
	close() {
		this.#closed = true;
		this.stop(false);
	}
	receive(data: unknown) {
		if (this.#closed) return;
		const issue = checkValue(Incoming, data);
		if (issue !== undefined) throw new Error("Unexpected demo message");
		const m = data as Static<typeof Incoming>;
		if (m.type === "end") return this.stop(false);
		if (m.type === "offer") {
			if (!this.scope || this.#now.offer || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(m.id))
				throw new Error("Unexpected offer");
			this.#set("pending", m.id, Date.now() + 60000);
			return;
		}
		if (m.id !== this.#now.offer) return;
		if (m.type === "stop") return this.stop(false);
		if (
			!this.#waiting ||
			m.seq !== this.#seq ||
			this.#now.phase !== "shared" ||
			this.#now.expires <= Date.now() ||
			m.answer.kind === "manual"
		)
			return this.stop();
		this.#waiting(m.answer);
	}
	decide(id: string, allow: boolean) {
		const now = this.#now;
		if (this.#closed || !id || id !== now.offer || !this.scope || now.expires <= Date.now()) return false;
		if (!allow) {
			this.stop();
			return true;
		}
		if (now.phase !== "pending") return false;
		// Small clock skew budget between guest and host. Neither side may exceed 30 minutes.
		const expires = Date.now() + 30 * 60000 - 1000;
		this.#set("shared", id, expires);
		this.#send({ type: "grant", id, expires });
		return true;
	}
	async act(session: string, action: Action, signal?: AbortSignal): Promise<Answer> {
		if (!session || session !== this.scope || this.#closed || this.#now.phase !== "shared" || signal?.aborted)
			return manual;
		if (this.#now.expires <= Date.now()) {
			this.stop();
			return manual;
		}
		if (this.#waiting) return { kind: "retry" };
		return await new Promise<Answer>((resolve) => {
			const cancel = () => this.stop();
			const timer = setTimeout(cancel, 5000);
			signal?.addEventListener("abort", cancel, { once: true });
			this.#waiting = (answer) => {
				this.#waiting = undefined;
				clearTimeout(timer);
				signal?.removeEventListener("abort", cancel);
				resolve(answer);
			};
			this.#send({ type: "act", id: this.#now.offer, seq: ++this.#seq, action });
		});
	}
}
