import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Standalone npm ci places Roam's built-ins under the plugin's node_modules.
// Roam rejects overlapping plugin roots. Load just the published files in
// a sibling directory, which also catches runtime files missing from "files".
let staged: string | undefined;
export function pluginRoot() {
	if (staged) return staged;
	const root = fileURLToPath(new URL("../", import.meta.url));
	const { files } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { files: string[] };
	const target = mkdtempSync(join(tmpdir(), "pi-swarm-plugin-"));
	process.once("exit", () => rmSync(target, { recursive: true, force: true }));
	for (const file of ["package.json", ...files]) cpSync(join(root, file), join(target, file), { recursive: true });
	staged = target;
	return target;
}
