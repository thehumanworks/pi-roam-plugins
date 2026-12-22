// The operating system's own "stay awake" program, run as a child for as long as the computer must not sleep. Each is
// also told Pi's process id and ends by itself with it, so a Pi that is killed never leaves a computer awake for good.

import { spawn } from "node:child_process";

/** A program and its arguments. */
export type Command = readonly [program: string, ...args: string[]];

/** The program that keeps a computer on `platform` awake until process `pid` ends; `undefined`: none is known. */
export function inhibitorFor(platform: NodeJS.Platform, pid: number): Command | undefined {
	switch (platform) {
		case "darwin":
			// -i: no idle sleep; the display may still turn off.
			return ["/usr/bin/caffeinate", "-i", "-w", String(pid)];
		case "linux":
			return [
				"systemd-inhibit",
				"--what=idle:sleep",
				"--who=Pi Roam",
				"--why=Keep awake is on",
				"tail",
				`--pid=${pid}`,
				"-f",
				"/dev/null",
			];
		default:
			return undefined;
	}
}

/** The most of a program's complaint kept, in characters. */
const COMPLAINT_MAX = 300;

/**
 * Runs `command` until it ends or `signal` aborts (it is then stopped), and answers why it ended. `started` is called
 * once it runs.
 */
export function runInhibitor([program, ...args]: Command, started: () => void, signal: AbortSignal): Promise<string> {
	return new Promise((resolve) => {
		const child = spawn(program, args, { stdio: ["ignore", "ignore", "pipe"], signal });
		let complaint = "";
		child.stderr.setEncoding("utf8").on("data", (text: string) => {
			complaint = (complaint + text).slice(0, COMPLAINT_MAX);
		});
		child.once("spawn", started);
		child.once("error", (error) => resolve(error.message));
		child.once("close", (code, by) => resolve(complaint.trim() || `${program} ended (${by ?? code})`));
	});
}
