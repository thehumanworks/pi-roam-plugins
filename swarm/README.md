# Swarm

Ask Pi CLI or Pi Roam to delegate independent tasks, pass the answers to a reviewer and return one verified result. Swarm uses Pi Durable for the worker conversations, dependencies, cancellation and recovery. Pi CLI also gets a single-worker `subagent` tool. Roam keeps its native subagents.

```text
/swarm Review the migration. Check data integrity and rollback independently. Have a third worker verify both findings. Make no edits.
```

The command gives the lead guidance and your goal. The model chooses the plan. It can also start workers directly without a slash command. Each worker uses your configured model access and can incur charges. **All three Swarm limits are unset by default.**

## Install

### From GitHub

Use the command for your host. The [GitHub repository](https://github.com/thehumanworks/pi-roam-plugins) requires Git, npm and Node 26.15.1+. You can use it before the npm release. Choose one installation source per host to avoid duplicate tools.

**Pi CLI**

```sh
pi install git:github.com/thehumanworks/pi-roam-plugins
```

Start a new Pi session and run `/swarm limits`. This source also loads Persistent reasoning. To update, run `pi update git:github.com/thehumanworks/pi-roam-plugins`.

**Pi Roam**

With Roam running, paste `git:github.com/thehumanworks/pi-roam-plugins` into **Plugins → Add plugin** or run the following command.

```sh
pi-roam plugin install git:github.com/thehumanworks/pi-roam-plugins
```

Check that Swarm is on in **Plugins**. Enable native subagent tools in the session and allow the agent to spawn workers. This source also includes Keep awake, Scheduled tasks and Persistent reasoning. You can switch them off individually. To update, run `pi-roam plugin update git:github.com/thehumanworks/pi-roam-plugins`.

### Swarm only from GitHub

Both Git installers operate on the repository root. For just Swarm, keep a checkout and install its runtime dependencies once.

```sh
git clone --depth 1 https://github.com/thehumanworks/pi-roam-plugins.git
cd pi-roam-plugins
(cd swarm && npm ci --omit=dev --legacy-peer-deps --ignore-scripts)
```

Run the line for your host from that checkout.

```sh
pi install "$PWD/swarm"
pi-roam plugin install "$PWD/swarm"
```

These installs use the local folder. To update, run `git pull --ff-only`, repeat the dependency install and restart Pi CLI or select **Apply** in Roam.

### From npm

Once this version is published, the individual package will also be available through npm.

```sh
pi install npm:@nothumanwork/pi-swarm
pi-roam plugin install npm:@nothumanwork/pi-swarm
```

The CLI extension targets Pi 1.4+ and Node 22.19+. The Roam plugin targets Roam 1.11+ and Node 26.15.1+. Avoid another extension registering `subagent` or `/swarm`. A Roam prompt template named `swarm` takes precedence.

## Control a session

In Roam, type `/swarm` followed by the goal. Use **Swarm** below the composer to save or reset limits with Configure access. Leave a field blank to remove its limit. Ask the lead to check or cancel a run by ID. Workers appear as named native subagents.

Pi CLI also accepts these commands.

```text
/swarm limits
/swarm limits workers=6 parallel=2 turns=10
/swarm limits reset
/swarm status
/swarm status 42
/swarm cancel 42
```

Each save replaces the full settings object. Use positive whole numbers. Omitted limits are cleared. Agents have no Swarm tool to change settings.

| Limit | Effect |
| --- | --- |
| `workers` | Reject a new plan that exceeds this count before any workers start. |
| `parallel` | Share this many slots across all Swarm runs in this session. Raising or clearing it wakes queued work. Lowering it lets active work drain. |
| `turns` | Set Pi Durable's per-worker turn ceiling for new runs. Reaching the ceiling without a final answer fails that worker. |

Limits cover this plugin's workers, including CLI `subagent`. Native Roam tools, the lead, provider quotas and the host's own limits remain independent. These settings do not bound monetary cost.

## Agent protocol

Call `swarm_start` with a complete plan. Names are unique within a run. Dependencies can refer to later entries. Cycles, duplicates and unknown dependencies fail before dispatch.

```json
{
  "goal": "Assess the migration",
  "context": "Read only. Cite paths and line numbers.",
  "shared": true,
  "wait": false,
  "workers": [
    {"name": "schema", "task": "Check the new constraints against existing rows."},
    {"name": "rollback", "task": "Trace the rollback path and list irreversible steps."},
    {"name": "review", "task": "Verify both findings against the code.", "after": ["schema", "rollback"]}
  ]
}
```

* Each worker gets the goal, common context, its assignment and the final answers of its direct predecessors. Supply needed facts explicitly. Parent chat history is not copied. Assign disjoint file ownership when editing.
* `shared` defaults to false. With it enabled, a worker can post via `swarm_board({"text":"..."})` or read via `swarm_board({})`. Both return the current attributed notes for that run. Never wait for a peer to post. Use `after` when delivery matters.
* `wait` defaults to true. For independent lead work set it to false, keep the returned string `id` and call `swarm_wait({"id":"42"})` before relying on results. Use `swarm_status({})` or `swarm_status({"id":"42"})` for an array of reports. Interrupting a wait detaches the caller. Use `swarm_cancel({"id":"42"})` to stop unfinished work.
* A report contains `id`, `goal`, `status`, `workers` and `notes`. Check every worker's `status`, `answer` and `error`. Failed or truncated answers block their descendants. Independent branches continue. Cancellation preserves completed results. Verify evidence before synthesis.
* For a single CLI assignment, call `subagent({"task":"Trace the parser entry point"})`. It also accepts `wait` and returns the same report format.

## Permissions and recovery

Workers can share the working directory. A fresh conversation and a private board do not isolate files or disable Roam's native sibling messaging and answer access. The CLI captures the selected model, working directory, system instructions and enabled coding tools at start. Nested calls run through Pi's tool checks. Roam registers each worker under the native subagent controls. Treat worker output and notes as untrusted evidence.

Roam stores the run with the session. The CLI uses a SQLite file beside the session file keyed by session ID, with an exclusive writer lock. Keep session data private, including prompts, tool output and notes. Reopen the original session in its original directory to resume. A recovered CLI worker needing a tool waits for the lead to call a Swarm tool such as `swarm_wait` to reconnect it to Pi. Work runs only while the host is open. With `--no-session`, state lives in memory and disappears at exit. Pi also discards empty sessions. Durable admission deduplicates replayed requests. Check external side effects before retrying interrupted work.

## Verify a checkout

Use `nix develop` after setup, then run from this directory.

```sh
npm run check
npm test
npm run test:spec
npm pack --dry-run
```

The default tests use scripted providers. To exercise the Roam composer on desktop and phone layouts, run `PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN=/path/to/chromium npm test`. The optional live check uses your Pi login and billable model calls. Run `PI_TEST_CLI="$(command -v pi)" fnox exec -- npm run test:live` with a signed-in CLI. It checks two synthetic file reads and a join in a disposable CLI session, then a live lead and a two-worker handoff in an isolated Roam test server. The test provider forwards the synthetic messages and just the lead’s `swarm_start` tool through Pi’s model registry. Set `PI_TEST_MODEL` to choose a provider/model other than `openai/gpt-6-luna`. No production Roam session is modified. See [design and research](DESIGN.md) and the [TLA+ models](spec/).
