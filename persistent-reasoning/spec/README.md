# Persistent reasoning protocol checks

From `pi-persistent-reasoning/`, run either command:

```sh
nix flake check --no-update-lock-file -L
nix develop --no-update-lock-file -c bash spec/check.sh
```

The first command builds the checks for the current platform, including the two pinned Pi CLI bundles. The second reruns the proof suite even if Nix has cached a successful build. Both use the versions in `flake.lock`. The first build can download dependencies. The suite makes no model calls and needs no Pi profile, login or npm install.

The proof derivation takes only the listed models, scripts and TypeScript sources. A Git-backed flake omits untracked files. To verify a migration before staging, copy `flake.nix`, `flake.lock`, `spec/`, `core/` and `strategies/` to a clean directory outside Git and run the commands there.

## What TLC checks

`Policy.tla` defines the decisions independently of TypeScript. Two models share those operators. TLC explores each finite state graph to a fixed point, not just a set of scripted traces. These are separate abstractions, not a proof of the composed application.

**`Session.tla` spans submissions.** It uses two hosts, two session identities, three routes and an unknown selection. A turn has four ticks of budget and the clock can advance one tick past the cutoff. A client wait can last one or two ticks.

- A Roam click requires an eligible Codex selection. A CLI flag or explicit `on` can enable other routes. On enable or user submission, a Codex or unconfirmed selection pins the session. Observing a different selection cannot set or clear the pin. Settlement and cancellation preserve it. Only disable (including session teardown) clears it.
- A new request must match the selected route. A pinned request must also match the session and use the client clock. Neither hosted persistence nor portable checks can substitute for it. Selection can change while a request is in flight.
- A fresh submission can start a new window. A native response can shorten it. Recovery cannot renew it or move a parked wake time. A queued message may interrupt the wait. No request or new client wait starts at or beyond the cutoff. An in-flight step can finish late.

**`Completion.tla` follows one submission.** Three ticks bound the time, not the number of actions. The model checks at most one final answer or blocker, no continuation after a terminal outcome, and no renewal. A focused check reserves the local gate before asynchronous advice. Only new evidence rearms it. All eight classifier availability sets follow the default order. Neither native nor Codex can issue a portable check. Two reservation identities let a delayed reply race a successor after steering. The old reply cannot change the turn or release the successor's gate.

`EventuallySettles` applies only to Completion. It assumes weak fairness for clock ticks while active and host settlement after closing. This does not guarantee a provider will return, a timer will fire or a cancelled tool will stop on time. Session checks safety without a fairness assumption.

## How the models meet the code

`runtime.mjs` runs production functions with synthetic inputs and writes **255 equalities** into a temporary `Runtime.tla`. TLC checks them against the independent operators before exploring Completion.

| Observations | Production decisions |
| ---: | --- |
| 118 | All 9 gate transitions, 8 classifier availability sets and 101 integer percentages at the default threshold |
| 48 | Pinning and permission for every combination of pin, candidate and session in the model |
| 8 | Whether the saved cutoff is active for a matching live run, a different run or an idle conversation |
| 26 | Window and sleep limits, exclusive expiry, fresh and resumed deadlines, bounded wake times |
| 24 | CLI begin, admission around expiry and server cutoff updates on each route |
| 19 | Hosted and client request shapes, including refusal of incompatible, malformed and expired client requests |
| 12 | Classifier dispatch and use of advice with cancellation or expiry during lookup or reply, plus normal controls |

`mutations.mjs` then introduces **13 faults** in disposable copies. These include allowing a classifier on a signed-in turn, a second check without evidence, releasing a newer reservation, losing a pin at settlement, switching protocols, extending a wait, keeping an idle clock active and changing the TypeScript cutoff from `>=` to `>`. Each must fail the expected invariant, action property or generated equality. A syntax error or a successful mutant fails the suite.

## Assumptions and integration tests

The models assume a nondecreasing clock, correct host events and eligibility metadata, a stable turn identity on resume, and faithful storage of checkpoints. A candidate is the host's classification, not proof of a login, provider identity or billing method. The models do not verify network behavior, clock accuracy, model judgment, arbitrary JavaScript interleavings or the contents of evidence. Runtime equalities sample the code. They cannot establish that every host hook calls it correctly.

For the separate offline CLI matrix, install workspace dependencies and run the packaged extension against both versions:

```sh
nix develop -c bash -c 'cd .. && npm ci --ignore-scripts'
nix develop -c bash test/matrix.sh
```

The matrix uses temporary Pi profiles, synthetic credentials and intercepted requests. Pi 1.4.0 uses a model overlay for Astra. Pi 1.10.0 uses its own catalog. See [the package verification instructions](../README.md#verify-a-checkout) for the separate Roam worker and page tests and their Node version.
