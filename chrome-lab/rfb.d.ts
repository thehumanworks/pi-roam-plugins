// noVNC 1.5.0 subset used by the view. Never bridge desktop clipboard events to Pi.
declare module "@novnc/novnc/lib/rfb.js" {
	class RFB extends EventTarget {
		constructor(target: HTMLElement, url: string, options: { shared: boolean });
		scaleViewport: boolean;
		resizeSession: boolean;
		clipViewport: boolean;
		dragViewport: boolean;
		protected _requestRemoteResize(): void;
		protected _screenSize(): { w: number; h: number };
		background: string;
		qualityLevel: number;
		sendKey(keysym: number, code?: string, down?: boolean): void;
		focus(): void;
		disconnect(): void;
	}
	const noVNC: { default: typeof RFB };
	export default noVNC;
}
