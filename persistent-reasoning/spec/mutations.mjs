// A parse error, a missed replacement or an unrelated violation is not a pass.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// check.sh runs us in a disposable directory containing the pristine models.
const work = mkdtempSync("mutants-");
const read = file => readFileSync(file, "utf8");
const write = (file, source) => writeFileSync(join(work, file), source);
function change(source, before, after) {
  if (source.split(before).length !== 2) throw Error(`Expected one occurrence of ${before}`);
  return source.replace(before, after);
}
function reject(name, source, config, expected) {
  write("Mutant.tla", source);
  const result = spawnSync("tlc", ["-workers", "1", "-cleanup", "-config", `${config}.cfg`, "Mutant.tla"],
    { cwd: work, encoding: "utf8" });
  if (result.error) throw result.error;
  if (!result.status || !expected.test(result.stdout)) {
    throw Error(`${name}: expected ${expected}\n${result.stdout}\n${result.stderr}`);
  }
  console.log(`Rejected: ${name}`);
}
for (const file of ["Policy.tla", "Completion.tla", "Completion.cfg", "Session.cfg"]) write(file, read(file));
function mutate(model, name, before, after, expected) {
  const source = change(read(`${model}.tla`), `MODULE ${model}`, "MODULE Mutant");
  reject(name, change(source, before, after), model, new RegExp(`Error: (Invariant|Action property) ${expected} is violated`));
}
mutate("Completion", "check again without new evidence", 'route = "local" /\\ gate = "open"', 'route = "local"', "Safe");
mutate("Completion", "stale callback releases successor", "IF id = pending", "IF pending # 0", "StaleIgnored");
mutate("Session", "defer the CLI pin until the first request", `phase' = "ready" /\\ pin' = PinFor(pin, candidate, session)`,
  `phase' = "ready" /\\ pin' = IF host = "cli" THEN pin ELSE session`, "Activation");
mutate("Session", "pin while rendering a changed selection", "UNCHANGED mode\n",
  `UNCHANGED <<phase, turn>> /\\ pin' = IF phase = "ready" THEN PinFor(pin, candidate', session') ELSE pin\n`, "ReadOnly");
mutate("Session", "forget the CLI pin on settlement", "Reset /\\ UNCHANGED pin",
  `Reset /\\ pin' = IF host = "cli" THEN None ELSE pin`, "PinPersists");
mutate("Session", "accept the same route in another session", "AllowedRoute(pin, candidate, session) = route",
  "candidate = route", "Isolated");
mutate("Session", "use the hosted clock on a signed-in turn", "IF Valid THEN Protocol(route)",
  'IF Valid THEN (IF route = "codex" THEN "hosted" ELSE Protocol(route))', "Isolated");
mutate("Session", "dispatch at the cutoff", "~Expired(deadline, now)", "now <= deadline", "BeforeExpiry");
mutate("Session", "reset elapsed time on resume", "wake' = wake /\\ UNCHANGED <<pin, route, now>>",
  "wake' = wake /\\ now' = 0 /\\ UNCHANGED <<pin, route>>", "NoExtension");
mutate("Session", "move a saved wake time on resume", "wake' = wake /\\",
  "wake' = (IF wake = 0 THEN 0 ELSE deadline) /\\", "KeepWake");

mutate("Completion", "allow a portable check on the signed-in route", 'route = "local" /\\ gate = "open"',
  'route \\in {"local", "codex"} /\\ gate = "open"', "Safe");

// Also break actual TypeScript decisions and regenerate the observations.
// All paths here are private copies, including under a read-only Nix source.
const root = join(import.meta.dirname, "..");
for (const dir of ["spec", "core", "strategies/codex", "strategies/native", "strategies/portable"]) {
  mkdirSync(join(work, dir), { recursive: true });
}
for (const file of ["spec/runtime.mjs", "core/astra.ts", "core/instructions.ts", "core/state.ts", "core/value.ts", "core/routes.ts",
  "strategies/codex/request.ts", "strategies/native/responses.ts", "strategies/portable/decision.ts"]) {
  copyFileSync(join(root, file), join(work, file));
}
function breakBudget(name, before, after, violated) {
  write("core/budget.ts", change(read(join(root, "core/budget.ts")), before, after));
  const observations = execFileSync(process.execPath, [join(work, "spec/runtime.mjs")], { encoding: "utf8" });
  const line = observations.split("\n").indexOf(violated) + 1;
  if (!line) throw Error(`${name}: mutation missed its observation`);
  reject(name, change(observations, "MODULE Runtime", "MODULE Mutant"),
    "Completion", new RegExp(`Error: Assumption line ${line}, .* of module Mutant is false`));
}
breakBudget("TypeScript treats the deadline as inclusive", "now >= deadline", "now > deadline",
  "ASSUME (Expired(3, 3)) = FALSE");
breakBudget("TypeScript keeps an idle clock active", "first && first === saved.first", "saved.first",
  "ASSUME (ActiveDeadline(1, 3, 0)) = 3");
