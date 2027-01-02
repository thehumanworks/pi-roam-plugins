import { workflowsPlugin } from "./plugin.ts";

export const messages = workflowsPlugin.messages({
	en: {
		app: "Workflows",
		title: "Workflow",
		read: "View workflow",
		run: "Run workflow",
		edit: "Edit workflow",
		automate: "Manage automatic runs",
		conflict: "This workflow changed. Reload the saved version or keep a copy of your edits.",
		busy: "A run is already in progress.",
		invalid: (reason: string) => reason,
		missing: "This workflow is no longer available.",
		rights: "You no longer have permission to run this workflow here.",
		noModel: "Choose a model in the agent step, or set a session default.",
	},
});
