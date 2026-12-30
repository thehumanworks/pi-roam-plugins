// Only the Pi server holds Secrets. The index never contains a username or password. Neither an index entry
// nor a vault token is a capability on the owner's or the worker's connection.
import {
	arr,
	type Context,
	obj,
	PersonId,
	type PiRoamPrincipal,
	type Static,
	type StoreSelf,
	str,
} from "@earendil-works/pi-roam/v1";
import { OneThing, PersonsRemoved } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { BrowserTools } from "./contract.ts";
import type { LoginRequest, LoginResult } from "./own.ts";
import { browserPlugin } from "./plugin.ts";
import type { Profiles } from "./profiles.ts";

const Entry = obj({ owner: PersonId, profile: str(), origin: str(), token: str() });
type Entry = Static<typeof Entry>;
const Index = browserPlugin.document("logins", {
	version: 1,
	schema: obj({ entries: arr(Entry) }),
	initial: () => ({ entries: [] as Entry[] }),
	persist: true,
	checkpointWhen: () => true,
});

type Request = { scope: string; owner: PersonId; request: LoginRequest };
type Saved = Omit<Entry, "token"> & { username: string; password: string };

export function loginVault(self: StoreSelf<PiRoamPrincipal>, profiles: () => Profiles) {
	// BrowserTools' fixed seed lives as long as the plugin's data. Place overrides don't own logins.
	const seed = self.get(OneThing, { kind: BrowserTools.name });
	const secrets = self.get(Secrets, {});
	const index = self.document(Index);
	let tail = Promise.resolve();
	function serial<T>(work: () => Promise<T>) {
		const next = tail.then(work);
		tail = next.then(
			() => {},
			() => {},
		);
		return next;
	}
	// Recover interrupted insertions and deletions. Only this plugin stores secrets on this seed.
	const clean = async (ctx: Context) => {
		const thing = seed.thing.value;
		if (thing) await secrets.keepOnly({ thing, tokens: index.value.entries.map((entry) => entry.token) }, ctx);
	};
	self.open(
		(ctx) => clean(ctx).catch(() => {}),
		() => {},
	);
	const drop = async (matches: (entry: Entry) => boolean, ctx: Context) => {
		await self.tx(async (tx) => {
			const draft = await tx.draft(index);
			draft.entries = draft.entries.filter((entry) => !matches(entry));
		}, ctx);
		await clean(ctx);
	};
	self.contribute(PersonsRemoved, (persons, ctx) => serial(() => drop((e) => persons.includes(e.owner), ctx)));

	async function use({ owner, scope, request }: Request, ctx: Context): Promise<LoginResult> {
		const { profile, origin, action } = request;
		const matches = (e: Omit<Entry, "token">) => e.owner === owner && e.profile === profile && e.origin === origin;
		return profiles()
			.current(scope)
			.login(scope, request, async (fill) => {
				const thing = seed.thing.value;
				if (!thing || ctx.abortSignal?.aborted) return "vaultError";
				const token = index.value.entries.find(matches)?.token;
				if (action.kind === "check") return token ? "saved" : "empty";
				if (action.kind === "forget") {
					await drop(matches, ctx);
					return "empty";
				}
				if (action.kind === "save") {
					const value = new TextEncoder().encode(
						JSON.stringify({ owner, profile, origin, username: action.username, password: action.password }),
					);
					try {
						if (token) await secrets.replace({ thing, token, value }, ctx);
						else {
							const created = await secrets.put({ thing, value }, ctx);
							await self.tx(async (tx) => {
								(await tx.draft(index)).entries.push({ owner, profile, origin, token: created });
							}, ctx);
						}
						return "saved";
					} finally {
						value.fill(0);
					}
				}
				if (!token) return "empty";
				return withSecret<LoginResult>(
					secrets,
					{ thing, token },
					async (bytes) => {
						const saved: Saved = JSON.parse(new TextDecoder().decode(bytes));
						if (!matches(saved) || ctx.abortSignal?.aborted) return "unsafe";
						return fill(saved.username, saved.password);
					},
					ctx,
				);
			});
	}
	// Vault and renderer errors are deliberately not serialized back to the page or traced with the request.
	return (args: Request, ctx: Context): Promise<LoginResult> => serial(() => use(args, ctx)).catch(() => "vaultError");
}
