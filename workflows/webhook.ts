import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { type Ctx, contribute, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { Http, HttpFailure, type HttpRequest, type HttpResponse } from "@earendil-works/pi-roam/v1/server";
import { workflowsPlugin } from "./plugin.ts";

const PATH = `/${workflowsPlugin.name}/hooks`;
const MAX_BODY = 32 * 1024;
const BODY_TIMEOUT_MS = 10_000;
const MAX_ACTIVE = 16;
const MAX_PEERS = 256;
const PEER_IDLE_MS = 60_000;
const BEARER = /^Bearer +([A-Za-z0-9_-]{43})$/i;
const HEX = /^[0-9a-f]{64}$/;
const DELIVERY = /^[ -~]{1,100}$/;
const WORKFLOW = /^[A-Za-z0-9_-]{1,128}$/;
const BODY_TYPE = /^(application\/json|text\/plain)(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;

type Delivery = { workflow: string; digest: string; delivery: string; text: string };
type Outcome = "missing" | "busy" | "invalid" | "duplicate" | "accepted";
type Deliver = (request: Delivery, ctx: Ctx<PiRoamPrincipal>) => Promise<Outcome>;

function digestOf(token: string): string {
	return createHash("sha256").update(token, "ascii").digest("hex");
}

/** Reveal the bearer at creation only; store its SHA-256 digest. */
export function newToken(): { token: string; digest: string } {
	const token = randomBytes(32).toString("base64url");
	return { token, digest: digestOf(token) };
}

/** Compare two well-formed digests without revealing how many bytes matched. */
export function matches(expected: string, received: string): boolean {
	return (
		expected.length === 64 &&
		received.length === 64 &&
		HEX.test(expected) &&
		HEX.test(received) &&
		timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(received, "hex"))
	);
}

/** The route does not use Pi sign-in. The store decides whether a digest may enqueue this workflow. */
export function serveWebhook(host: FacetHost<PiRoamPrincipal>, deliver: Deliver): void {
	contribute(host, workflowsPlugin.id("webhook-route"), (self) => {
		const admit = rateLimit();
		let active = 0;
		self.contribute(Http, {
			routes: {
				[`POST ${PATH}/:workflow`]: {
					crossSite: true,
					handler: async (request, ctx) => {
						const workflow = request.params.workflow;
						if (workflow === undefined || !WORKFLOW.test(workflow) || request.path !== `${PATH}/${workflow}`) {
							return failure(404);
						}
						if (!admit(request.remoteAddress) || active >= MAX_ACTIVE) return failure(429);
						// crossSite is anonymous even if the client sends a Pi cookie. Fail closed if that changes.
						const token = BEARER.exec(request.headers.get("authorization") ?? "")?.[1];
						if (ctx.principal !== undefined || token === undefined) return failure(401);
						const delivery = request.headers.get("idempotency-key");
						// Headers joins repeated values with comma-space; don't treat those as one id.
						if (delivery === null || !DELIVERY.test(delivery) || delivery.includes(", ")) return failure(400);
						const type = BODY_TYPE.exec(request.headers.get("content-type") ?? "")?.[1]?.toLowerCase();
						const encoding = request.headers.get("content-encoding");
						if (type === undefined || (encoding !== null && encoding.toLowerCase() !== "identity")) {
							return failure(415);
						}
						active++;
						try {
							const text = await readPayload(request, type === "application/json");
							if (typeof text !== "string") return failure(text);
							ctx.abortSignal?.throwIfAborted();
							switch (
								await deliver(
									{ workflow, digest: digestOf(token), delivery, text },
									ctx as Ctx<PiRoamPrincipal>,
								)
							) {
								case "accepted":
								case "duplicate":
									return { kind: "json", status: 202, value: {}, headers: { "Cache-Control": "no-store" } };
								case "missing":
									return failure(401);
								case "busy":
									return failure(429);
								case "invalid":
									return failure(400);
							}
						} catch {
							// Chord reports thrown route errors. A callback's error may include external input.
							return failure(500);
						} finally {
							active--;
						}
					},
				},
			},
		});
	});
}

function failure(status: number): HttpResponse {
	return {
		kind: "error",
		status,
		headers: {
			"Cache-Control": "no-store",
			...(status === 401 ? { "WWW-Authenticate": 'Bearer realm="workflow webhook"' } : {}),
			...(status === 429 ? { "Retry-After": "1" } : {}),
			...(status === 408 ? { Connection: "close" } : {}),
		},
	};
}

async function readPayload(request: HttpRequest, json: boolean): Promise<string | 400 | 408 | 413> {
	let expired = false;
	let timeout: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<408>((resolve) => {
		timeout = setTimeout(() => {
			expired = true;
			resolve(408);
		}, BODY_TIMEOUT_MS);
	});
	const body = async () => {
		try {
			const chunks: Uint8Array[] = [];
			for await (const chunk of request.body(MAX_BODY)) {
				if (expired) return 408 as const;
				chunks.push(chunk);
			}
			const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
			if (json) JSON.parse(text);
			return text;
		} catch (error) {
			return error instanceof HttpFailure && error.status === 413 ? (413 as const) : (400 as const);
		}
	};
	try {
		return await Promise.race([body(), deadline]);
	} finally {
		clearTimeout(timeout);
	}
}

type Bucket = { tokens: number; at: number };

function spend(bucket: Bucket, now: number, capacity: number, refillMs: number): boolean {
	bucket.tokens = Math.min(capacity, bucket.tokens + (now - bucket.at) / refillMs);
	bucket.at = now;
	if (bucket.tokens < 1) return false;
	bucket.tokens--;
	return true;
}

/** Process-local backpressure, before body reads. Use the socket peer only, never a caller-supplied address. */
function rateLimit(): (peer: string | undefined) => boolean {
	const global: Bucket = { tokens: 128, at: performance.now() };
	const peers = new Map<string, Bucket>();
	return (peer = "") => {
		const now = performance.now();
		if (!spend(global, now, 128, 100)) return false;
		let bucket = peers.get(peer);
		if (bucket === undefined) {
			if (peers.size >= MAX_PEERS) {
				for (const [key, used] of peers) {
					if (now - used.at >= PEER_IDLE_MS) peers.delete(key);
				}
				if (peers.size >= MAX_PEERS) return false;
			}
			bucket = { tokens: 32, at: now };
			peers.set(peer, bucket);
		}
		return spend(bucket, now, 32, 500);
	};
}
