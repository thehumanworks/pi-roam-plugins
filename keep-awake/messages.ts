// The plugin's texts people read: the switch, its command, and what the switch is doing now.

import { awakePlugin } from "./plugin.ts";

export const messages = awakePlugin.messages({
	en: {
		title: "Keep awake",
		turnOn: "Keep this computer awake",
		turnOff: "Let this computer sleep",
		off: "This computer may go to sleep, which pauses Pi and its agents.",
		starting: "Turning on…",
		on: "This computer stays awake while Pi is running. The screen can still turn off.",
		unsupported: (platform: string) => `Not available on ${platform}.`,
		failed: (why: string) => `Not keeping it awake: ${why}. Trying again.`,
	},
	de: {
		title: "Wach halten",
		turnOn: "Diesen Computer wach halten",
		turnOff: "Diesen Computer schlafen lassen",
		off: "Dieser Computer darf in den Ruhezustand gehen. Pi und seine Agenten pausieren dann.",
		starting: "Wird eingeschaltet…",
		on: "Dieser Computer bleibt wach, solange Pi läuft. Der Bildschirm darf ausgehen.",
		unsupported: (platform: string) => `Unter ${platform} nicht verfügbar.`,
		failed: (why: string) => `Wird nicht wach gehalten: ${why}. Neuer Versuch folgt.`,
	},
});
