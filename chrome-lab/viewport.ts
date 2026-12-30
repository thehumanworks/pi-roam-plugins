// Chrome 159 on Linux won't make a window narrower than 500px. Give the
// toolbar a bit more room, then let noVNC scale BOTH pixels and input.
export function desktopSize(w: number, h: number) {
	const scale = Math.max(1, 540 / w, 460 / h);
	return { w: Math.min(1920, Math.round(w * scale)), h: Math.min(1440, Math.round(h * scale)) };
}
