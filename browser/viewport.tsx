// Only an owner viewing the active pane requests pixels. Images are never chat attachments or agent tool results.
import { ErrorLine, KeyboardIcon, OpenInFullIcon, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import styles from "./browser.module.css";
import { messages } from "./messages.ts";
import type { Input } from "./own.ts";
import type { Connection } from "./view.tsx";

const keys = ["Backspace", "Enter", "Delete", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const;

export function Viewport({ held, tab, origin }: { held: Connection; tab: string; origin: string }) {
	const { t } = useMessages(messages);
	const [ready, setReady] = useState(false);
	const canvas = useRef<HTMLCanvasElement>(null);
	const [failure, setFailure] = useState("");
	const [keyboard, setKeyboard] = useState(false);
	const [zoom, setZoom] = useState(false);
	const [typed, setTyped] = useState("");
	const { plain } = held;
	const { overlap: read } = useAction(held);
	const { overlap: input, error } = useAction(held);
	const stage = useRef<HTMLDivElement>(null);
	const touch = useRef(false);
	const lastMove = useRef(0);
	const send = (event: Input) => void input((ctx) => plain.input({ tab, origin, input: event }, ctx));
	// Apply the actual pane dimensions to the offscreen tab. A static page waits on Chrome rather
	// than taking periodic screenshots. No React rerender is needed to draw the next frame.
	useEffect(() => {
		let timer: number | undefined;
		let previous = "";
		let done = false;
		let sentSize = "";
		const schedule = (ms: number) => {
			timer = window.setTimeout(draw, ms);
		};
		const draw = async () => {
			const panel = stage.current;
			const surface = canvas.current;
			if (done || !panel || !surface) return;
			if (document.hidden || !panel.clientWidth || !panel.clientHeight) return schedule(420);
			const width = Math.min(panel.clientWidth, 1920);
			const height = Math.min(panel.clientHeight, 1440);
			const scale = clamp(window.devicePixelRatio || 1, 1, 2);
			const dimension = `${width}x${height}@${scale}`;
			const size = sentSize === dimension ? {} : { size: { width, height, scale } };
			const result = await read((ctx) => plain.frame({ tab, origin, previous, ...size }, ctx));
			if (done) return;
			if (result.kind === "failed") {
				setFailure(result.error);
				return schedule(1500);
			}
			sentSize = dimension;
			setFailure("");
			if (result.value.jpeg) {
				const source = new Image();
				source.src = `data:image/jpeg;base64,${result.value.jpeg}`;
				try {
					await source.decode();
				} catch {
					if (!done) schedule(120);
					return;
				}
				if (done) return;
				if (surface.width !== source.width) surface.width = source.width;
				if (surface.height !== source.height) surface.height = source.height;
				surface.getContext("2d", { alpha: false })?.drawImage(source, 0, 0);
				setReady(true);
			}
			previous = result.value.version;
			// The server waits for a changed frame, so there is no polling delay to add here.
			void draw();
		};
		void draw();
		return () => {
			done = true;
			window.clearTimeout(timer);
		};
	}, [plain, tab, origin, read]);
	const button = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		const el = button.current;
		if (!el) return;
		return gestures(el, touch, (event) => input((ctx) => plain.input({ tab, origin, input: event }, ctx)));
	}, [input, plain, tab, origin]);
	return (
		<>
			<ErrorLine text={failure || error} />
			<div className={styles.stage} ref={stage} data-zoom={zoom || undefined}>
				{!ready && <span>{t("wait")}</span>}
				<button
					type="button"
					ref={button}
					hidden={!ready}
					className={styles.screen}
					aria-label={t("preview")}
					onPointerMove={(event) => {
						if (
							event.pointerType !== "mouse" ||
							event.target === event.currentTarget ||
							event.timeStamp - lastMove.current < 60
						)
							return;
						lastMove.current = event.timeStamp;
						send({ kind: "move", ...position(event.currentTarget, event) });
					}}
					onPaste={(event) => {
						event.preventDefault();
						const text = event.clipboardData.getData("text/plain");
						if (text) send({ kind: "text", text: text.slice(0, 8192) });
					}}
					onClick={(event) => {
						// Touch taps are handled on pointerup. Ignore the browser's follow-up click.
						if (touch.current || event.target === event.currentTarget) return;
						event.currentTarget.focus({ preventScroll: true });
						send({ kind: "click", ...position(event.currentTarget, event) });
					}}
					onKeyDown={(event) => {
						if (event.metaKey || event.ctrlKey || event.altKey) return;
						const key = keys.find((k) => k === event.key);
						if (!key && event.key.length !== 1) return;
						event.preventDefault();
						event.stopPropagation();
						send(key ? { kind: "key", key } : { kind: "text", text: event.key });
					}}
				>
					<canvas ref={canvas} aria-label={t("preview")} data-browser-page={ready ? "ready" : "starting"} />
				</button>
			</div>
			<div className={styles.keys}>
				<button
					type="button"
					aria-pressed={zoom}
					title={t(zoom ? "fit" : "zoom")}
					aria-label={t(zoom ? "fit" : "zoom")}
					onClick={() => setZoom(!zoom)}
				>
					<OpenInFullIcon />
				</button>
				<button
					type="button"
					aria-pressed={keyboard}
					title={t("keyboard")}
					aria-label={t("keyboard")}
					onClick={() => setKeyboard(!keyboard)}
				>
					<KeyboardIcon />
				</button>
				{keyboard && (
					<form
						onSubmit={(event) => {
							event.preventDefault();
							if (typed) send({ kind: "text", text: typed });
							setTyped("");
						}}
					>
						<input
							type="text"
							autoComplete="off"
							spellCheck={false}
							maxLength={8192}
							placeholder={t("typeHint")}
							aria-label={t("keyboard")}
							value={typed}
							onChange={(event) => setTyped(event.target.value)}
						/>
						<button type="submit" disabled={!typed}>
							{t("send")}
						</button>
						<button type="button" onClick={() => send({ kind: "key", key: "Enter" })}>
							{t("enter")}
						</button>
					</form>
				)}
			</div>
		</>
	);
}
function clamp(n: number, min: number, max: number) {
	return Math.max(min, Math.min(n, max));
}
function position(el: HTMLElement, event: { clientX: number; clientY: number }) {
	const box = (el.querySelector("canvas") ?? el).getBoundingClientRect();
	return {
		x: clamp((event.clientX - box.left) / box.width, 0, 1),
		y: clamp((event.clientY - box.top) / box.height, 0, 1),
	};
}

type Point = { x: number; y: number };
type Drag = {
	id: number;
	point: Point;
	x: number;
	y: number;
	moved: boolean;
	time: number;
	velocity: number;
};

/** A touch drag doesn't end in a click. Capture it and send motion while the finger is still down. */
function gestures(el: HTMLButtonElement, touch: { current: boolean }, send: (input: Input) => Promise<unknown>) {
	let drag: Drag | undefined;
	let inertia = 0;
	let pending: Point | undefined;
	let delta = 0;
	let busy = false;
	// Don't build a queue of old moves on a slow connection. Send the first immediately and combine the rest.
	const flush = async () => {
		if (busy) return;
		busy = true;
		while (pending) {
			const wheel = { kind: "wheel", ...pending, delta: clamp(delta, -2000, 2000) } as const;
			pending = undefined;
			delta = 0;
			await send(wheel);
		}
		busy = false;
	};
	const scroll = (point: Point, dy: number) => {
		if (!dy) return;
		// In zoom mode pan the enlarged canvas first, then carry on through the page.
		const before = el.scrollTop;
		if (el.scrollHeight > el.clientHeight) el.scrollTop += dy;
		const rest = dy - (el.scrollTop - before);
		if (Math.abs(rest) < 0.5) return;
		pending = point;
		delta += (rest * el.clientHeight) / el.scrollHeight;
		void flush();
	};
	const stop = () => {
		cancelAnimationFrame(inertia);
		inertia = 0;
	};
	const wheel = (event: WheelEvent) => {
		if (event.ctrlKey) return;
		event.preventDefault();
		stop();
		const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1;
		el.scrollLeft += event.deltaX * unit;
		scroll(position(el, event), event.deltaY * unit);
	};
	const down = (event: PointerEvent) => {
		touch.current = event.pointerType !== "mouse";
		const moving = !!inertia;
		stop();
		drag = undefined;
		if (!touch.current || !event.isPrimary || event.target === el) return;
		el.setPointerCapture(event.pointerId);
		drag = {
			id: event.pointerId,
			point: position(el, event),
			x: event.clientX,
			y: event.clientY,
			time: event.timeStamp,
			velocity: 0,
			moved: moving,
		};
	};
	const move = (event: PointerEvent) => {
		if (!drag || drag.id !== event.pointerId) return;
		const dx = drag.x - event.clientX;
		const dy = drag.y - event.clientY;
		if (!drag.moved && Math.hypot(dx, dy) < 6) return;
		drag.moved = true;
		el.scrollLeft += dx;
		scroll(drag.point, dy);
		drag.velocity = dy / Math.max(event.timeStamp - drag.time, 8);
		drag.time = event.timeStamp;
		drag.y = event.clientY;
		drag.x = event.clientX;
	};
	const up = (event: PointerEvent) => {
		if (!drag || drag.id !== event.pointerId) return;
		if (drag.x !== event.clientX || drag.y !== event.clientY) move(event);
		const { point, moved, velocity, time } = drag;
		drag = undefined;
		if (!moved) {
			el.focus({ preventScroll: true });
			void send({ kind: "click", ...point });
			return;
		}
		if (
			event.timeStamp - time > 80 ||
			Math.abs(velocity) < 0.35 ||
			window.matchMedia("(prefers-reduced-motion: reduce)").matches
		)
			return;
		let speed = clamp(velocity, -2.5, 2.5);
		let last = performance.now();
		const coast = (now: number) => {
			const ms = clamp(now - last, 0, 40);
			last = now;
			scroll(point, speed * ms);
			speed *= Math.exp(-ms / 160);
			inertia = Math.abs(speed) > 0.08 ? requestAnimationFrame(coast) : 0;
		};
		inertia = requestAnimationFrame(coast);
	};
	const cancel = (event: PointerEvent) => {
		if (drag?.id === event.pointerId) drag = undefined;
	};
	const controller = new AbortController();
	const { signal } = controller;
	el.addEventListener("wheel", wheel, { passive: false, signal });
	el.addEventListener("pointerdown", down, { signal });
	el.addEventListener("pointermove", move, { signal });
	el.addEventListener("pointerup", up, { signal });
	el.addEventListener("pointercancel", cancel, { signal });
	el.addEventListener("lostpointercapture", cancel, { signal });
	const reset = () => {
		stop();
		drag = undefined;
		pending = undefined;
		delta = 0;
	};
	document.addEventListener("visibilitychange", reset, { signal });
	return () => {
		reset();
		controller.abort();
	};
}
