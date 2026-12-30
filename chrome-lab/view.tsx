import {
	AddIcon,
	CommandScope,
	ErrorLine,
	type Held,
	KeyboardIcon,
	LockIcon,
	OpenInFullIcon,
	PublicIcon,
	SmartToyIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import noVNC from "@novnc/novnc/lib/rfb.js";
import { useEffect, useRef, useState } from "react";
import styles from "./lab.module.css";
import { messages } from "./messages.ts";
import { DEMO, Screen } from "./own.ts";
import { desktopSize } from "./viewport.ts";

// Pi bundles the npm CommonJS entry point with Node-style default interop.
// noVNC 1.5.0 uses the same box for its resize request and its local canvas.
// Adjust only the former. Keep scaling and pointer transforms in noVNC. Recheck
// these two internal hooks when changing the pinned dependency.
class RFB extends noVNC.default {
	#requesting = false;
	override _requestRemoteResize() {
		const { w, h } = super._screenSize();
		if (w < 1 || h < 1) return;
		this.#requesting = true;
		try {
			super._requestRemoteResize();
		} finally {
			this.#requesting = false;
		}
	}
	override _screenSize() {
		const size = super._screenSize();
		return this.#requesting ? desktopSize(size.w, size.h) : size;
	}
}
const READ = ["status"] as const;
type HeldScreen = Held<typeof Screen, typeof READ>;
export function Lab({ scope }: { scope: string }) {
	const { t } = useMessages(messages);
	const hold = useHeld(Screen, { scope }, READ);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready")
		return <div className={styles.center}>{hold.kind === "unavailable" ? t("owner") : t("loading")}</div>;
	return <Viewer held={hold.held} inSession={!!scope} />;
}

function shortcut(rfb: RFB, key: string, shift = false) {
	rfb.focus();
	rfb.sendKey(0xffe3, "ControlLeft", true);
	if (shift) rfb.sendKey(0xffe1, "ShiftLeft", true);
	rfb.sendKey((shift ? key.toUpperCase() : key).charCodeAt(0), `Key${key.toUpperCase()}`);
	if (shift) rfb.sendKey(0xffe1, "ShiftLeft", false);
	rfb.sendKey(0xffe3, "ControlLeft", false);
}
function type(rfb: RFB, text: string) {
	for (const char of text) {
		const code = char.codePointAt(0)!;
		if (code >= 32 && code !== 127) rfb.sendKey(code < 256 ? code : 0x1000000 + code);
	}
}
function demo(rfb: RFB) {
	shortcut(rfb, "t");
	type(rfb, `${DEMO}/`);
	rfb.sendKey(0xff0d, "Enter");
}

function Viewer({ held, inSession }: { held: HeldScreen; inSession: boolean }) {
	const { t } = useMessages(messages);
	const { status } = held.data;
	const { plain } = held;
	const { run, pending, error } = useAction(held);
	const [attachment, setAttachment] = useState<{ url: string; viewer: string }>();
	const [live, setLive] = useState(false);
	const [failed, setFailed] = useState(false);
	const [zoom, setZoom] = useState(false);
	const [keyboard, setKeyboard] = useState(false);
	const [input, setInput] = useState("");
	const target = useRef<HTMLDivElement>(null);
	const connection = useRef<RFB | undefined>(undefined);
	const occupied = status.occupied && !attachment;
	const secure = window.isSecureContext;
	const start = async () => {
		setFailed(false);
		const result = await run((ctx) => plain.attach({}, ctx));
		if (result.kind === "done") {
			if (result.value) setAttachment(result.value);
			else setFailed(true);
		}
	};
	useEffect(() => {
		const host = target.current;
		if (!attachment || !host) return;
		let closed = false;
		const fail = () => {
			if (closed) return;
			setFailed(true);
			setAttachment(undefined);
		};
		const watchdog = window.setTimeout(fail, 15000);
		const connected = () => {
			if (closed) return;
			window.clearTimeout(watchdog);
			setLive(true);
		};
		try {
			const url = new URL(attachment.url, location.origin);
			if (url.origin !== location.origin) throw new Error("Unexpected desktop origin");
			url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
			const rfb = new RFB(host, url.href, { shared: false });
			connection.current = rfb;
			rfb.scaleViewport = true;
			rfb.background = "transparent";
			rfb.qualityLevel = 9;
			rfb.addEventListener("connect", connected);
			rfb.addEventListener("disconnect", () => {
				if (connection.current === rfb) connection.current = undefined;
				fail();
			});
		} catch {
			fail();
		}
		const leave = () => {
			if (closed) return;
			connection.current?.disconnect();
			connection.current = undefined;
			setAttachment(undefined);
		};
		window.addEventListener("pagehide", leave);
		return () => {
			closed = true;
			window.clearTimeout(watchdog);
			window.removeEventListener("pagehide", leave);
			connection.current?.disconnect();
			connection.current = undefined;
			host.replaceChildren();
			setLive(false);
			setKeyboard(false);
			setInput("");
			setZoom(false);
		};
	}, [attachment]);
	useEffect(() => {
		const rfb = connection.current;
		if (!rfb || !live) return;
		rfb.scaleViewport = !zoom;
		rfb.clipViewport = zoom;
		rfb.dragViewport = zoom;
		rfb.resizeSession = !zoom;
	}, [live, zoom]);
	const decide = (allow: boolean) => {
		if (attachment) void run((ctx) => plain.decide({ viewer: attachment.viewer, offer: status.offer, allow }, ctx));
	};
	const rfb = connection.current;
	return (
		<CommandScope keeps="control-keys">
			<section
				className={styles.lab}
				data-lab={live ? "live" : attachment ? "waiting" : "offline"}
				aria-label={t("title")}
			>
				{!attachment ? (
					<div className={styles.center}>
						<div className={styles.intro}>
							<div className={styles.brand}>
								<PublicIcon />
								{t("title")}
							</div>
							<h2>{t("intro")}</h2>
							<p>{t("about")}</p>
							<p>{inSession ? t("help") : t("personal")}</p>
							<p className={styles.notice}>{t("caution")}</p>
							{!secure ? (
								<p>{t("secure")}</p>
							) : occupied ? (
								<output>{t("busy")}</output>
							) : failed ? (
								<output>{t("stopped")}</output>
							) : null}
							<ErrorLine text={error} />
							<button
								type="button"
								className={styles.primary}
								data-connect=""
								disabled={pending || occupied || !secure}
								onClick={start}
							>
								{failed ? t("reconnect") : t("start")}
							</button>
						</div>
					</div>
				) : (
					<>
						<div className={styles.bar}>
							<span className={styles.brand} title={t("caution")}>
								<PublicIcon />
								<span>{t("profile")}</span>
							</span>
							<button
								type="button"
								title={t("demo")}
								aria-label={t("demo")}
								data-demo=""
								disabled={!live}
								onClick={() => rfb && demo(rfb)}
							>
								<AddIcon />
								<span>{t("demoShort")}</span>
							</button>
							<div className={styles.gap} />
							<button
								type="button"
								disabled={!live}
								title={t("keys")}
								aria-label={t("keys")}
								aria-pressed={keyboard}
								onClick={() => setKeyboard((v) => !v)}
							>
								<KeyboardIcon />
							</button>
							<button
								type="button"
								disabled={!live}
								title={zoom ? t("fit") : t("zoom")}
								aria-label={zoom ? t("fit") : t("zoom")}
								aria-pressed={zoom}
								onClick={() => setZoom((v) => !v)}
							>
								<OpenInFullIcon />
							</button>
							<button type="button" data-disconnect="" onClick={() => setAttachment(undefined)}>
								{t("disconnect")}
							</button>
						</div>
						<ErrorLine text={error} />
						{!live && <output className={styles.loading}>{t("loading")}</output>}
						<div className={styles.display} ref={target} data-display="" />
						{keyboard && rfb && (
							<form
								className={styles.keys}
								onSubmit={(e) => {
									e.preventDefault();
									type(rfb, input);
									setInput("");
								}}
							>
								<input
									aria-label={t("type")}
									autoComplete="off"
									autoCapitalize="off"
									spellCheck={false}
									maxLength={1024}
									placeholder={t("type")}
									value={input}
									onChange={(e) => setInput(e.target.value)}
								/>
								<button type="submit">{t("send")}</button>
								<button type="button" onClick={() => rfb.sendKey(0xff0d, "Enter")}>
									{t("enter")}
								</button>
								<button type="button" onClick={() => rfb.sendKey(0xff08, "Backspace")}>
									⌫
								</button>
							</form>
						)}
						<footer className={styles.foot} data-share={status.phase}>
							{status.phase === "idle" ? (
								<>
									<span>
										<LockIcon />
										{t("pin")}
									</span>
									<div className={styles.gap} />
									{inSession && (
										<button
											type="button"
											disabled={!live}
											title={t("help")}
											data-popup=""
											onClick={() => rfb && shortcut(rfb, "y", true)}
										>
											<SmartToyIcon />
											{t("agent")}
										</button>
									)}
								</>
							) : status.phase === "pending" ? (
								<>
									<div className={styles.prompt}>
										<b>{DEMO}</b>
										<p>{t("ask")}</p>
									</div>
									<button type="button" disabled={pending} onClick={() => decide(false)}>
										{t("decline")}
									</button>
									<button
										type="button"
										disabled={!live || pending}
										data-allow=""
										className={styles.primary}
										onClick={() => decide(true)}
									>
										{t("allow")}
									</button>
								</>
							) : (
								<>
									<span>
										<SmartToyIcon />
										{t(
											"shared",
											new Date(status.expires).toLocaleTimeString([], {
												hour: "2-digit",
												minute: "2-digit",
											}),
										)}
									</span>
									<button type="button" data-revoke="" disabled={pending} onClick={() => decide(false)}>
										{t("stop")}
									</button>
								</>
							)}
						</footer>
					</>
				)}
			</section>
		</CommandScope>
	);
}
