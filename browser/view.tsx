import { Button } from "@earendil-works/elanor-react";
import {
	AddIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	CloseIcon,
	ConfirmSheet,
	ErrorLine,
	type Held,
	KeyIcon,
	LockIcon,
	PersonIcon,
	PublicIcon,
	RefreshIcon,
	SearchIcon,
	SmartToyIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import styles from "./browser.module.css";
import { messages } from "./messages.ts";
import {
	type Command,
	Desktop,
	type LoginRequest,
	type LoginResult,
	MAIN,
	type Status,
	type Tab,
	TEMP,
} from "./own.ts";
import { addressBar, loginOrigin, siteOf, webAddress } from "./sites.ts";
import { Viewport } from "./viewport.tsx";

const READ = ["status", "proposal"] as const;
export type Connection = Held<typeof Desktop, typeof READ>;
type Controls = { status: Status; run: (command: Command) => void; pending: boolean };

export function BrowserView({ scope }: { scope: string }) {
	const { t } = useMessages(messages);
	const hold = useHeld(Desktop, { scope }, READ);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready")
		return <div className={styles.center}>{hold.kind === "unavailable" ? t("owner") : t("loading")}</div>;
	return <Panel held={hold.held} inSession={!!scope} />;
}

function Panel({ held, inSession }: { held: Connection; inSession: boolean }) {
	const { t } = useMessages(messages);
	const { status, proposal } = held.data;
	const { pending, error, run: dispatch } = useAction(held);
	const { profile, selected, tabs } = status;
	const [vault, setVault] = useState<string>();
	const [confirm, setConfirm] = useState<{ profile: string; command: Command }>();
	const run = (command: Command) => {
		setVault(undefined);
		if (command.kind === "quit" || (profile === TEMP && (command.kind === "create" || command.kind === "switch"))) {
			setConfirm({ profile, command });
		} else void dispatch((ctx) => held.plain.command({ profile, command }, ctx));
	};
	const controls = { run, pending, status };
	const tab = tabs.find((tab) => tab.id === selected);
	const blank = !tab || tab.url === "about:blank";
	const origin = siteOf(tab?.url ?? "");
	const address = <Address key={tab?.id ?? profile} run={run} pending={pending} tab={tab} />;
	const source = webAddress(tab?.url ?? "")?.origin;
	const secure = profile !== TEMP && window.isSecureContext && loginOrigin(tab?.url ?? "");
	const loginKey = `${profile}:${selected}:${secure}`;
	const shared = !!status.grant || status.busy.includes(selected);
	const showVault = !!secure && !shared && vault === loginKey;
	return (
		<section aria-label={t("title")} className={styles.browser} data-browser-profile={profile}>
			<div className={styles.top}>
				<div className={styles.bar}>
					<ProfilePicker key={profile} {...controls} />
					<nav className={styles.tabs} aria-label={t("tabs")}>
						{tabs.map((item) => (
							<div key={item.id} className={styles.tab} data-current={item === tab || undefined}>
								<button
									type="button"
									title={item.title || item.url}
									disabled={pending}
									aria-pressed={item === tab}
									onClick={() => run({ kind: "select", tab: item.id })}
								>
									{status.busy.includes(item.id) || (status.grant && item === tab) ? (
										<SmartToyIcon aria-hidden />
									) : (
										<PublicIcon aria-hidden />
									)}
									<span>
										{item.url === "about:blank" ? t("newTab") : item.title || item.url || t("loading")}
									</span>
								</button>
								<button
									type="button"
									title={t("close")}
									aria-label={t("close")}
									disabled={pending}
									onClick={() => run({ kind: "close", tab: item.id })}
								>
									<CloseIcon />
								</button>
							</div>
						))}
					</nav>
					<button
						type="button"
						title={t("newTab")}
						aria-label={t("newTab")}
						disabled={pending}
						onClick={() => run({ kind: "open" })}
					>
						<AddIcon />
					</button>
				</div>
				{!blank && (
					<div className={styles.nav}>
						{(
							[
								["back", ChevronLeftIcon],
								["forward", ChevronRightIcon],
								["reload", RefreshIcon],
							] as const
						).map(([kind, Icon]) => (
							<button
								type="button"
								title={t(kind)}
								aria-label={t(kind)}
								key={kind}
								disabled={pending}
								onClick={() => run({ kind, tab: selected })}
							>
								<Icon />
							</button>
						))}
						{address}
						{secure && (
							<button
								type="button"
								title={t("vault")}
								aria-label={t("vault")}
								aria-pressed={showVault}
								disabled={pending || shared}
								onClick={() => setVault(showVault ? undefined : loginKey)}
							>
								<KeyIcon />
							</button>
						)}
					</div>
				)}
			</div>
			<ErrorLine text={error} />
			{proposal && (
				<div className={styles.offer}>
					<p>{t("offer")}</p>
					<bdi dir="ltr">{proposal}</bdi>
					<Button
						hierarchy="primary"
						density="compact"
						disabled={pending}
						onClick={() => run({ kind: "open", url: proposal })}
					>
						{t("openIn", profile)}
					</Button>
					<button
						type="button"
						disabled={pending}
						onClick={() => void dispatch((ctx) => held.plain.dismiss({ url: proposal }, ctx))}
					>
						{t("dismiss")}
					</button>
				</div>
			)}
			{showVault ? (
				<Vault key={loginKey} held={held} origin={secure} close={() => setVault(undefined)} />
			) : blank ? (
				<div className={styles.center}>
					<div className={styles.home}>
						<div className={styles.globe}>
							<PublicIcon aria-hidden />
						</div>
						<h2>{t("start")}</h2>
						{address}
						<p>{t(profile === MAIN ? "defaultHint" : profile === TEMP ? "tempHint" : "savedHint")}</p>
						{profile !== TEMP && window.isSecureContext && (
							<p className={styles.tip}>
								<KeyIcon aria-hidden />
								{t("vaultHint")}
							</p>
						)}
					</div>
				</div>
			) : source ? (
				<Viewport key={`${tab.id}:${source}`} held={held} tab={tab.id} origin={source} />
			) : (
				<div className={styles.center}>
					<div className={styles.home}>
						<h2>{t("native")}</h2>
						<p>{t("desktop")}</p>
					</div>
				</div>
			)}
			<div className={styles.bottom}>
				{status.paused && <p aria-live="polite">{t("handoff")}</p>}
				{!showVault && (inSession || status.busy.includes(selected)) && origin ? (
					<Sharing key={`${selected}:${origin}`} {...controls} origin={origin} />
				) : (
					!showVault && !inSession && <span className={styles.hint}>{t("shareHint")}</span>
				)}
				{(status.running || profile === TEMP) && (
					<button type="button" className={styles.quit} disabled={pending} onClick={() => run({ kind: "quit" })}>
						{t(profile === TEMP ? "tempEnd" : "quit")}
					</button>
				)}
			</div>
			{confirm && (
				<ConfirmSheet
					title={t(confirm.profile === TEMP ? "tempEnd" : "quit")}
					text={confirm.profile === TEMP ? t("tempConfirm") : t("quitNote", confirm.profile)}
					act={t(confirm.profile === TEMP ? "tempEnd" : "quit")}
					onClose={() => setConfirm(undefined)}
					onConfirm={(ctx) => held.plain.command(confirm, ctx)}
				/>
			)}
		</section>
	);
}

function Address({ tab, pending, run }: { tab?: Tab } & Pick<Controls, "pending" | "run">) {
	const { t } = useMessages(messages);
	const [draft, setDraft] = useState<string>();
	const [invalid, setInvalid] = useState(false);
	const current = tab && tab.url !== "about:blank" ? tab.url : "";
	return (
		<form
			className={styles.address}
			onSubmit={(event) => {
				event.preventDefault();
				if (pending) return;
				const url = addressBar(draft ?? current);
				if (!url) return setInvalid(true);
				setDraft(undefined);
				run(tab ? { kind: "go", tab: tab.id, url } : { kind: "open", url });
			}}
		>
			<SearchIcon aria-hidden />
			<input
				value={draft ?? current}
				aria-label={t("address")}
				data-browser-address=""
				readOnly={pending}
				placeholder={t("address")}
				type="text"
				autoComplete="off"
				autoCapitalize="none"
				spellCheck={false}
				enterKeyHint="go"
				maxLength={8192}
				onChange={(event) => {
					setDraft(event.target.value);
					setInvalid(false);
				}}
				onFocus={(event) => event.currentTarget.select()}
				onKeyDown={(event) => {
					if (event.key === "Escape") {
						setInvalid(false);
						setDraft(undefined);
						event.currentTarget.blur();
					}
				}}
			/>
			<button type="submit" title={t("go")} aria-label={t("go")} disabled={pending}>
				<ChevronRightIcon />
			</button>
			{invalid && <span role="alert">{t("badAddress")}</span>}
		</form>
	);
}

function ProfilePicker({ status, pending, run }: Controls) {
	const { t } = useMessages(messages);
	const [creating, setCreating] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	if (creating)
		return (
			<form
				className={styles.create}
				onSubmit={(event) => {
					event.preventDefault();
					if (input.current?.value.trim()) {
						run({ kind: "create", name: input.current.value.trim() });
						setCreating(false);
					}
				}}
			>
				<input ref={input} maxLength={40} aria-label={t("profileName")} placeholder={t("profileName")} required />
				<button type="submit">{t("save")}</button>
				<button type="button" aria-label={t("cancel")} onClick={() => setCreating(false)}>
					<CloseIcon />
				</button>
			</form>
		);
	return (
		<label className={styles.picker} title={t("profile")}>
			<PersonIcon aria-hidden />
			<select
				value={status.profile}
				aria-label={t("profile")}
				disabled={pending}
				onChange={(event) => {
					const name = event.target.value;

					if (name === "+new") return setCreating(true);
					run(name === "+temp" ? { kind: "temporary" } : { kind: "switch", name });
				}}
			>
				{status.profiles.map((profile) => (
					<option key={profile} value={profile}>
						{profile}
					</option>
				))}
				{status.profile === TEMP && <option value={TEMP}>{TEMP}</option>}
				<option value="+new">{t("create")}</option>
				{status.profile !== TEMP && <option value="+temp">{t("temporary")}</option>}
			</select>
		</label>
	);
}

function Sharing({ status, pending, run, origin }: Controls & { origin: string }) {
	const { t } = useMessages(messages);
	const [confirm, setConfirm] = useState(false);
	const { selected, grant } = status;
	if (status.busy.includes(selected))
		return (
			<div className={styles.share}>
				<SmartToyIcon />
				{t("busy")}
				<button type="button" disabled={pending} onClick={() => run({ kind: "revoke", tab: selected })}>
					{t("stop")}
				</button>
			</div>
		);
	if (grant)
		return (
			<div className={styles.share} data-active="" aria-live="polite">
				<SmartToyIcon />
				<span>
					{t("shared", new Date(grant.expires).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))}
				</span>
				<button type="button" disabled={pending} onClick={() => run({ kind: "stop" })}>
					{t("stop")}
				</button>
			</div>
		);
	if (confirm)
		return (
			<div className={styles.share}>
				<p>{t("approve", origin)}</p>
				<Button
					hierarchy="primary"
					disabled={pending}
					density="compact"
					onClick={() => {
						setConfirm(false);
						run({ kind: "share", tab: selected, origin });
					}}
				>
					{t("allow")}
				</Button>
				<button type="button" onClick={() => setConfirm(false)}>
					{t("cancel")}
				</button>
			</div>
		);
	return (
		<div className={styles.share}>
			<LockIcon />
			<span>{t("private")}</span>
			<button type="button" disabled={pending} onClick={() => setConfirm(true)}>
				{t("share")}
			</button>
		</div>
	);
}

/** Uncontrolled inputs: no credentials in React state, the transcript, or the page being viewed. */
function Vault({ held, origin, close }: { held: Connection; origin: string; close: () => void }) {
	const { t } = useMessages(messages);
	const { profile, selected: tab } = held.data.status;
	const { plain } = held;
	const { run, pending, overlap } = useAction(held);
	const [result, setResult] = useState<LoginResult>();
	const [edit, setEdit] = useState(false);
	const [forget, setForget] = useState(false);
	const username = useRef<HTMLInputElement>(null);
	const password = useRef<HTMLInputElement>(null);
	useEffect(() => {
		let gone = false;
		void overlap((ctx) => plain.login({ profile, origin, tab, action: { kind: "check" } }, ctx)).then((answer) => {
			if (!gone) setResult(answer.kind === "done" ? answer.value : "vaultError");
		});
		return () => {
			gone = true;
		};
	}, [overlap, plain, profile, origin, tab]);
	const apply = async (action: LoginRequest["action"]) => {
		const answer = await run((ctx) => plain.login({ profile, tab, origin, action }, ctx));
		if (answer.kind === "busy") return;
		if (answer.kind === "done" && answer.value === "filled") return close();
		setResult(answer.kind === "done" ? answer.value : "vaultError");
		setEdit(false);
		setForget(false);
	};
	const saved = result === "saved" || result === "noForm";
	return (
		<div className={styles.center}>
			<div className={styles.home} data-browser-vault="">
				<div className={styles.globe}>
					<KeyIcon aria-hidden />
				</div>
				<h2>{t("vault")}</h2>
				<bdi dir="ltr">{origin}</bdi>
				<p>{t("vaultScope", profile)}</p>
				{!result ? (
					<p>{t("loading")}</p>
				) : forget ? (
					<>
						<p>{t("vaultForgetNote")}</p>
						<div className={styles.shortcuts}>
							<Button hierarchy="secondary" disabled={pending} onClick={() => setForget(false)}>
								{t("cancel")}
							</Button>
							<Button hierarchy="primary" disabled={pending} onClick={() => void apply({ kind: "forget" })}>
								{t("vaultForget")}
							</Button>
						</div>
					</>
				) : result === "empty" || edit ? (
					<>
						<p>{t("vaultMissing")}</p>
						<form
							className={styles.vault}
							autoComplete="off"
							onSubmit={(event) => {
								event.preventDefault();
								if (pending || !username.current?.value || !password.current?.value) return;
								void apply({
									kind: "save",
									username: username.current.value,
									password: password.current.value,
								});
								event.currentTarget.reset();
							}}
						>
							<label>
								{t("username")}
								<input
									ref={username}
									aria-label={t("username")}
									required
									type="text"
									autoComplete="off"
									spellCheck={false}
									autoCapitalize="none"
									maxLength={512}
								/>
							</label>
							<label>
								{t("password")}
								<input
									ref={password}
									aria-label={t("password")}
									required
									type="password"
									autoComplete="new-password"
									maxLength={4096}
								/>
							</label>
							<Button type="submit" hierarchy="primary" disabled={pending}>
								{t(edit ? "vaultReplace" : "vaultSave")}
							</Button>
						</form>
					</>
				) : saved ? (
					<>
						<p aria-live="polite">{t(result === "noForm" ? "vaultNoForm" : "vaultSaved")}</p>
						<div className={styles.shortcuts}>
							<Button hierarchy="primary" disabled={pending} onClick={() => void apply({ kind: "fill" })}>
								{t("vaultFill")}
							</Button>
							<Button hierarchy="secondary" disabled={pending} onClick={() => setEdit(true)}>
								{t("vaultReplace")}
							</Button>
							<Button hierarchy="tertiary" disabled={pending} onClick={() => setForget(true)}>
								{t("vaultForget")}
							</Button>
						</div>
					</>
				) : (
					<ErrorLine text={t(result === "vaultError" ? "vaultError" : "vaultUnsafe")} />
				)}
				<Button hierarchy="tertiary" disabled={pending} onClick={close}>
					{t("done")}
				</Button>
			</div>
		</div>
	);
}
