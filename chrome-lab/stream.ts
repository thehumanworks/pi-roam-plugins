import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkValue, lit, obj } from "@earendil-works/pi-roam/v1";
import type { WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import { decode, encode, Lease } from "./lease.ts";
import type { State } from "./own.ts";

// Only reuse Lima's existing private control socket. Never read an SSH config,
// forward an agent, dial a network fallback or interpolate a guest command.
const commands = {
	display: "sudo -n -u viewer /usr/bin/socat STDIO UNIX-CONNECT:/run/chrome-lab/display",
	extension: "sudo -n -u viewer /usr/bin/python3 -I /opt/pi-lab/vm/relay.py",
};
const control = () => join(homedir(), ".pi-chrome-lab", "desktop", "ssh.sock");
export async function running() {
	const entry = await lstat(control()).catch(() => undefined);
	return entry?.isSocket() && entry.uid === process.getuid?.() && (entry.mode & 0o077) === 0;
}
function channel(which: keyof typeof commands) {
	return spawn(
		"/usr/bin/ssh",
		[
			"-T",
			"-F",
			"/dev/null",
			"-S",
			control(),
			"-o",
			"BatchMode=yes",
			"-o",
			"ProxyCommand=/usr/bin/false",
			"labadmin@127.0.0.1",
			commands[which],
		],
		{
			env: { PATH: "/usr/bin:/bin" },
			stdio: ["pipe", "pipe", "ignore"],
		},
	);
}
const Ready = obj({ type: lit("ready") });

/** Separate, bounded streams: screen + input for a person, typed requests for an approved demo only. */
export function connect(socket: WebSocketHandle, scope: string, changed: (state: State) => void, ended: () => void) {
	const display = channel("display");
	const extension = scope ? channel("extension") : undefined;
	let closed = false;
	let ready = false;
	// Pi's Http sockets already ping after 15s of silence and terminate a silent peer 15s later.
	const lease = new Lease(
		scope,
		(message) => {
			if (!extension || !ready || closed || !extension.stdin.writable) return close();
			extension.stdin.write(encode(message));
		},
		(state) => {
			if (!closed) changed(state);
		},
	);
	function close() {
		if (closed) return;
		closed = true;
		lease.close();
		for (const child of [display, extension]) {
			if (!child) continue;
			child.stdin.end();
			child.stdout.destroy();
			if (child.exitCode === null) child.kill();
		}
		if (socket.readyState === socket.OPEN) socket.close(4000, "Disconnected");
		ended();
	}
	socket.once("close", close);
	socket.once("error", close);
	for (const child of [display, extension]) {
		if (!child) continue;
		child.once("error", close);
		child.once("exit", close);
		child.stdin.on("error", close);
		child.stdout.on("error", close);
	}
	// With a slow link, at most one write sits in ws at a time; stdout pauses the SSH channel.
	display.stdout.on("data", (bytes: Buffer) => {
		if (closed || socket.readyState !== socket.OPEN) return close();
		display.stdout.pause();
		socket.send(bytes, { binary: true }, (error?: Error) => {
			if (error) close();
			else if (!closed) display.stdout.resume();
		});
	});
	socket.on("message", (bytes: unknown, binary: boolean) => {
		if (closed || socket.readyState !== socket.OPEN || !binary || !Buffer.isBuffer(bytes)) return close();
		if (!display.stdin.write(bytes)) socket.pause();
	});
	display.stdin.on("drain", () => {
		if (!closed) socket.resume();
	});
	const unpack = decode((m) => {
		if (ready) return lease.receive(m);
		if (checkValue(Ready, m) !== undefined) return close();
		ready = true;
	});
	extension?.stdout.on("data", (bytes: Buffer) => {
		if (closed) return;
		try {
			unpack(bytes);
		} catch {
			close();
		}
	});
	return { lease, close };
}
