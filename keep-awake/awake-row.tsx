// The switch as the owner sees it: a row in Pi's Settings, under This Pi, saying what it does now. And its command,
// handled for the page's life so Cmd+K turns it on or off from anywhere.

import type { MessagesOf, Translator } from "@earendil-works/pi-roam/v1";
import {
	BoltIcon,
	type Command,
	ErrorLine,
	type Held,
	SwitchRow,
	useAction,
	useCommand,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type AwakeStatus, KeepAwake } from "./contract.ts";
import { messages } from "./messages.ts";
import { awakePlugin } from "./plugin.ts";

const READ = ["enabled", "status"] as const;

const ENABLED = ["enabled"] as const;

/** Keep this computer awake: offered while it is off. */
export const StayAwake: Command = { id: awakePlugin.id("on"), title: messages.message("turnOn"), icon: BoltIcon };

/** Let this computer sleep: offered while it is on. */
export const AllowSleep: Command = { id: awakePlugin.id("off"), title: messages.message("turnOff"), icon: BoltIcon };

/** The row in Pi's Settings; nothing for anyone but an owner. */
export function AwakeRow() {
	const hold = useHeld(KeepAwake, {}, READ);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	return hold.kind === "ready" ? <Row held={hold.held} /> : null;
}

function Row({ held }: { readonly held: Held<typeof KeepAwake, typeof READ> }) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const { enabled, status } = held.data;
	return (
		<>
			<SwitchRow
				checked={enabled}
				data={{ "data-awake": status.kind }}
				description={describe(status, t)}
				disabled={action.pending}
				Icon={BoltIcon}
				label={t("title")}
				onChange={(on) => void action.run((ctx) => held.plain.setEnabled({ enabled: on }, ctx))}
			/>
			<ErrorLine text={action.error} />
		</>
	);
}

/** The plugin's messages in the reader's language. */
type Words = Translator<(typeof messages)["namespace"], MessagesOf<typeof messages>>;

/** What `status` means, in words. */
function describe(status: AwakeStatus, t: Words): string {
	switch (status.kind) {
		case "unsupported":
			return t("unsupported", status.platform);
		case "failed":
			return t("failed", status.why);
		default:
			return t(status.kind);
	}
}

/** Handles the command that applies now, for owners; draws nothing. */
export function AwakeCommands() {
	const hold = useHeld(KeepAwake, {}, ENABLED);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const turn = (on: boolean) =>
		held === undefined || held.data.enabled === on
			? undefined
			: () => action.run((ctx) => held.plain.setEnabled({ enabled: on }, ctx));
	useCommand(StayAwake, turn(true));
	useCommand(AllowSleep, turn(false));
	return null;
}
