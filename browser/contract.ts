import { admin, str } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { browserPlugin } from "./plugin.ts";

/** Pi's per-place switches control the available tools, never the owner's permission to use a tab. */
export const SWITCHES = ["open", "read", "navigate", "click", "fill", "scroll"] as const;
export const BrowserTools = browserPlugin.thing("tools", toolSwitches(SWITCHES, "Browser tools"));
export const BrowserApp = browserPlugin.view("app");

/** A named shortcut, not a profile. Opening it still requires the separate owner-only Desktop contract. */
export const BrowserShortcut = browserPlugin.thing("shortcut", {
	version: 1,
	make: { atLeast: admin, for: "people" },
	state: { scope: str() },
	ticks: {
		read: { label: messages.message("openShortcut"), gives: ["scope"], atLeast: admin, for: "people" },
	},
});
export const ShortcutView = browserPlugin.view("shortcut");
