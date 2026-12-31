// Exercise both installers in disposable profiles. The default uses a Git
// snapshot of tracked working files so unpublished changes can be tested.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const host = "github.com/thehumanworks/pi-roam-plugins";
const source = `git:${host}`;
const scratch = mkdtempSync(join(tmpdir(), "swarm-install-"));
const root = fileURLToPath(new URL("../", import.meta.url));
const checkout = join(scratch, "source");
const server = join(scratch, "roam");
const cli = process.env.PI_TEST_CLI || "pi";
const remote = process.argv.includes("--remote");
const env = {
	PATH: process.env.PATH,
	HOME: scratch,
	PI_CODING_AGENT_DIR: join(scratch, "agent"),
	TMPDIR: tmpdir(),
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_TERMINAL_PROMPT: "0",
	GIT_ALLOW_PROTOCOL: remote ? "https" : "file",
	npm_config_ignore_scripts: "true",
	npm_config_audit: "false",
	npm_config_fund: "false",
	npm_config_update_notifier: "false",
};

function run(cmd, args, cwd = scratch) {
	const result = spawnSync(cmd, args, {
		encoding: "utf8",
		env,
		cwd,
		timeout: 180000,
	});
	if (result.error) throw result.error;
	// The server's start output can contain a one-use sign-in link.
	assert.equal(
		result.status,
		0,
		args[0] === "start"
			? "Roam failed to start"
			: `${cmd} ${args[0]} failed\n${result.stderr}`,
	);
	return result;
}

function useSnapshot() {
	const files = run("git", ["ls-files", "-z"], root)
		.stdout.split("\0")
		.filter(Boolean);
	for (const file of files) cpSync(join(root, file), join(checkout, file));
	const git = (...args) => run("git", args, checkout);
	git("init", "-q", "-b", "main");
	git("add", ".");
	git(
		"-c",
		"user.name=Pi tester",
		"-c",
		"user.email=test@example.invalid",
		"commit",
		"-qm",
		"Install candidate",
	);
	// The config belongs to the temporary HOME. No refs or settings in the real repo change.
	git(
		"config",
		"--global",
		`url.${pathToFileURL(checkout).href}.insteadOf`,
		`https://${host}`,
	);
	return git("rev-parse", "HEAD").stdout.trim();
}

const roam = (...args) => run("pi-roam", [...args, "--dir", server]);
try {
	const revision = remote ? undefined : useSnapshot();
	console.log(
		"Testing",
		source,
		remote ? "from GitHub" : "from the local snapshot",
	);
	run(cli, ["install", source]);
	const probe = run(cli, ["--offline", "--no-session", "-p", "/swarm limits"]);
	assert.match(probe.stderr + probe.stdout, /Swarm limits unset/);
	assert.doesNotMatch(probe.stderr, /Failed to load extension/i);
	if (revision)
		assert.doesNotMatch(probe.stderr, /Host-provided extension packages/i);
	console.log("Pi loaded /swarm");
	try {
		roam("start", "--port", "0");
		roam("plugin", "install", source, "--yes");
		const { sources } = JSON.parse(roam("plugin", "sources", "--json").stdout);
		const repo = sources.find((item) => item.source === source);
		assert.ok(repo?.plugins.includes("nothumanwork.swarm"));
		if (revision) assert.equal(repo.running.commit, revision);
		const { plugins } = JSON.parse(roam("plugin", "list", "--json").stdout);
		const installed = plugins.find((p) => p.name === "nothumanwork.swarm");
		assert.equal(installed?.origin, "installed");
		assert.equal(installed.state, "loaded");
		assert.equal(installed.switch.on, true);
		console.log("Roam loaded and enabled Swarm at", repo.running.commit);
	} finally {
		roam("stop");
	}
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
