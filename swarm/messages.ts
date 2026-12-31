import { swarmPlugin } from "./plugin.ts";

export const messages = swarmPlugin.messages({
	en: {
		name: "Swarm",
		hint: "Give Pi a goal to split among workers",
		title: "Swarm limits",
		description: "Use /swarm followed by a goal. Leave a field blank for no limit in this session.",
		workers: "Workers per run",
		parallel: "Workers at once",
		turns: "Turns per worker",
		unlimited: "No limit",
		reset: "Reset limits",
		save: "Save",
		invalid: "Use positive whole numbers or leave the fields blank.",
	},
	de: {
		name: "Schwarm",
		hint: "Pi ein Ziel zur Aufteilung unter Agenten geben",
		title: "Schwarmgrenzen",
		description: "Gib /swarm und danach ein Ziel ein. Leere Felder setzen in dieser Sitzung keine Grenze.",
		workers: "Agenten pro Lauf",
		parallel: "Agenten gleichzeitig",
		turns: "Runden pro Agent",
		unlimited: "Unbegrenzt",
		reset: "Zurücksetzen",
		save: "Speichern",
		invalid: "Gib positive ganze Zahlen ein oder lasse die Felder leer.",
	},
});
