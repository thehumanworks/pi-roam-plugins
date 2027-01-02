import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { type TestContext, test } from "node:test";
import {
	BACKGROUND_CONTEXT,
	createHost,
	defineFacet,
	type PiRoamPrincipal,
	Server,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { Authenticators, createHttp } from "@earendil-works/pi-roam/v1/server";
import { workflowsPlugin } from "../plugin.ts";
import { matches, newToken, serveWebhook } from "../webhook.ts";

const ORIGIN = "http://127.0.0.1:8090";
const PATH = "/nothumanwork.workflows/hooks";
const WORKFLOW = uuidv7();
const CONNECTION = { localAddress: "127.0.0.1", localPort: 8090, remoteAddress: "127.0.0.1" };
type Deliver = Parameters<typeof serveWebhook>[1];
type Delivery = Parameters<Deliver>[0];

/** Real Chord host and routing, with no Pi instance, persistent store or network listener. */
async function fixture(t: TestContext, deliver: Deliver) {
	const errors: unknown[] = [];
	let signIns = 0;
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		onError: (error) => errors.push(error),
	});
	const http = createHttp(host, { onError: (error) => errors.push(error) }, BACKGROUND_CONTEXT);
	t.after(async () => {
		await http.close(BACKGROUND_CONTEXT);
		await host.close(BACKGROUND_CONTEXT);
		assert.deepEqual(errors, []);
		assert.equal(signIns, 0, "the webhook must not consult Pi sign-in");
	});
	const loaded = await host.load(
		[
			{ name: "chord.http", facet: http.facet },
			{
				name: workflowsPlugin.name,
				facet: defineFacet((host, self) => {
					serveWebhook(host, deliver);
					self.contribute(Authenticators, () => {
						signIns++;
						return { kind: "server" };
					});
				}),
			},
		],
		BACKGROUND_CONTEXT,
	);
	assert.deepEqual(loaded.failed, []);
	const credential = newToken();
	return {
		credential,
		request(
			options: {
				method?: string;
				path?: string;
				body?: BodyInit;
				headers?: Readonly<Record<string, string | null>>;
				peer?: string;
			} = {},
		) {
			const headers = new Headers({
				host: "127.0.0.1:8090",
				authorization: `Bearer ${credential.token}`,
				"idempotency-key": "delivery-1",
				"content-type": "text/plain",
			});
			for (const [name, value] of Object.entries(options.headers ?? {})) {
				if (value === null) headers.delete(name);
				else headers.set(name, value);
			}
			const method = options.method ?? "POST";
			const body = method === "GET" || method === "HEAD" ? undefined : (options.body ?? "test event");
			const request = new Request(`${ORIGIN}${options.path ?? `${PATH}/${WORKFLOW}`}`, {
				method,
				headers,
				...(body === undefined ? {} : { body, duplex: "half" }),
			});
			return http.fetch(request, { ...CONNECTION, remoteAddress: options.peer ?? CONNECTION.remoteAddress });
		},
	};
}

test("generates independent 32-byte bearers and compares the exact SHA-256 digests", () => {
	const one = newToken();
	const two = newToken();
	assert.match(one.token, /^[A-Za-z0-9_-]{43}$/);
	assert.equal(Buffer.from(one.token, "base64url").length, 32);
	assert.notEqual(one.token, two.token);
	assert.equal(one.digest, createHash("sha256").update(one.token).digest("hex"));
	assert.equal(matches(one.digest, one.digest), true);
	assert.equal(matches(one.digest, two.digest), false);
	assert.equal(matches(one.digest, one.token), false);
	assert.equal(matches(one.digest, `${one.digest}\n`), false);
	assert.equal(matches("x".repeat(64), "x".repeat(64)), false);
});

test("accepts exact raw JSON and UTF-8 text on the anonymous POST route", async (t) => {
	const received: Delivery[] = [];
	const app = await fixture(t, async (request, ctx) => {
		assert.equal(ctx.principal, undefined);
		received.push(request);
		return matches(app.credential.digest, request.digest) ? "accepted" : "missing";
	});
	const body = ' {"status": "ça marche"}\n';
	const response = await app.request({
		body,
		headers: {
			"Content-Type": 'Application/JSON; charset="UTF-8"',
			"Sec-Fetch-Site": "cross-site",
			Origin: "https://client.example",
			Cookie: "pi=session",
		},
	});
	assert.equal(response.status, 202);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), {});
	assert.equal((await app.request({ body: "hello 👋", headers: { "Idempotency-Key": "x".repeat(100) } })).status, 202);
	assert.deepEqual(received, [
		{ workflow: WORKFLOW, digest: app.credential.digest, delivery: "delivery-1", text: body },
		{ workflow: WORKFLOW, digest: app.credential.digest, delivery: "x".repeat(100), text: "hello 👋" },
	]);
});

test("rejects invalid path, method, auth, key, encoding and payload without delivering", async (t) => {
	let deliveries = 0;
	const app = await fixture(t, async () => {
		deliveries++;
		return "accepted";
	});
	const stream = new ReadableStream({
		start(controller) {
			controller.enqueue(new Uint8Array(32 * 1024));
			controller.enqueue(new Uint8Array(1));
			controller.close();
		},
	});
	const cases: [NonNullable<Parameters<typeof app.request>[0]>, number][] = [
		[{ method: "GET" }, 404],
		[{ method: "DELETE" }, 404],
		[{ method: "OPTIONS" }, 404],
		[{ path: `${PATH}/%61` }, 404],
		[{ path: `${PATH}/${WORKFLOW}/other` }, 404],
		[{ headers: { Authorization: null } }, 401],
		[{ headers: { Authorization: "Bearer short" } }, 401],
		[{ headers: { "Idempotency-Key": null } }, 400],
		[{ headers: { "Idempotency-Key": "x".repeat(101) } }, 400],
		[{ headers: { "Idempotency-Key": "é" } }, 400],
		[{ headers: { "Idempotency-Key": "first, second" } }, 400],
		[{ headers: { "Content-Type": null }, body: new Uint8Array([65]) }, 415],
		[{ headers: { "Content-Type": "text/html" } }, 415],
		[{ headers: { "Content-Type": "text/plain; charset=ISO-8859-1" } }, 415],
		[{ headers: { "Content-Encoding": "gzip" } }, 415],
		[{ headers: { "Content-Type": "application/json" }, body: "{not-json" }, 400],
		[{ body: new Uint8Array([0xc3, 0x28]) }, 400],
		[{ body: "é".repeat(16_385) }, 413],
		[{ body: stream }, 413],
	];
	for (const [options, status] of cases) assert.equal((await app.request(options)).status, status);
	assert.equal(deliveries, 0);
	assert.equal((await app.request({ body: "é".repeat(16_384) })).status, 202);
	assert.equal(deliveries, 1);
});

test("maps callback outcomes without revealing the workflow, digest, payload or error", async (t) => {
	const app = await fixture(t, async ({ digest, delivery, text }) => {
		if (!matches(app.credential.digest, digest)) return "missing";
		if (delivery === "throw") throw new Error(text);
		if (delivery === "missing" || delivery === "busy" || delivery === "invalid" || delivery === "duplicate") {
			return delivery;
		}
		return "accepted";
	});
	const missing = await app.request({ headers: { Authorization: null } });
	const plain = await missing.text();
	const unknown: Readonly<Record<string, string>>[] = [
		{ Authorization: `Bearer ${newToken().token}` },
		{ "Idempotency-Key": "missing" },
	];
	for (const headers of unknown) {
		const response = await app.request({ headers });
		assert.equal(response.status, missing.status);
		assert.equal(response.headers.get("www-authenticate"), missing.headers.get("www-authenticate"));
		assert.equal(await response.text(), plain);
	}
	for (const [delivery, status] of [
		["busy", 429],
		["invalid", 400],
		["duplicate", 202],
		["throw", 500],
	] as const) {
		const response = await app.request({ body: "private event body", headers: { "Idempotency-Key": delivery } });
		assert.equal(response.status, status);
		assert.doesNotMatch(await response.text(), /private event body/);
		if (status === 429) assert.equal(response.headers.get("retry-after"), "1");
		if (status === 202) assert.equal(response.headers.get("cache-control"), "no-store");
	}
});

test("does not acknowledge a delivery until the callback settles", async (t) => {
	const entered = Promise.withResolvers<void>();
	const stored = Promise.withResolvers<void>();
	const app = await fixture(t, async () => {
		entered.resolve();
		await stored.promise;
		return "accepted";
	});
	let responded = false;
	const request = app.request().then((response) => {
		responded = true;
		return response;
	});
	try {
		await entered.promise;
		assert.equal(responded, false);
	} finally {
		stored.resolve();
	}
	assert.equal((await request).status, 202);
});

test("rate-limits a burst for the socket peer, leaving a different peer able to deliver", async (t) => {
	let deliveries = 0;
	const app = await fixture(t, async () => {
		deliveries++;
		return "accepted";
	});
	const statuses: number[] = [];
	for (let i = 0; i < 48; i++) statuses.push((await app.request()).status);
	assert.equal(statuses[0], 202);
	assert.ok(statuses.includes(429));
	assert.equal(deliveries, statuses.filter((status) => status === 202).length);
	assert.equal((await app.request({ peer: "127.0.0.2" })).status, 202);
});
