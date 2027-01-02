# Pi Roam plugins

Six independent plugins for [Pi Roam](https://pi.dev/roam).

| Folder | Plugin | What it does |
| --- | --- | --- |
| [`browser`](browser/README.md) | Browser | Browse inside Pi with a shared Chrome profile and an encrypted login vault. Give an agent access to one site in one tab. |
| [`keep-awake`](keep-awake/README.md) | Keep awake | A switch that stops this computer from sleeping on its own while Pi is running |
| [`persistent-reasoning`](persistent-reasoning/README.md) | Persistent reasoning | Gives GPT-6.3 Astra a local clock and a per-turn deadline with ChatGPT sign-in. Also works in Pi CLI. |
| [`scheduled-tasks`](scheduled-tasks/README.md) | Scheduled tasks | Prompts that run by themselves, once or on a schedule |
| [`swarm`](swarm/README.md) | Swarm | Delegate a plan to durable workers, share findings and review answers. Also adds single-worker delegation to Pi CLI. |
| [`workflows`](workflows/README.md) | Workflows | Build, run and share visual workflows on desktop, mobile or through a Pi agent |

Each installs, switches off and updates on its own.

## Install

To install [Swarm alone from GitHub](swarm/README.md#swarm-only-from-github), use a local checkout. The Git commands below install the repository bundle and need Git, npm and Node 26.15.1+. Choose one source per extension or plugin to avoid duplicates.

### Pi CLI

Install [Swarm](swarm/README.md) and [Persistent reasoning](persistent-reasoning/README.md#pi-cli) together from GitHub.

```sh
pi install git:github.com/thehumanworks/pi-roam-plugins
```

Run `/swarm limits` and `/persistent status` in a new session to check them. For Persistent reasoning alone, use npm (Node 22.19+).

```sh
pi install npm:@nothumanwork/pi-persistent-reasoning
```

### Pi Roam

In **Plugins → Add plugin**, enter `git:github.com/thehumanworks/pi-roam-plugins` for Keep awake,
Scheduled tasks, Persistent reasoning and Swarm. You can switch each plugin on or off separately.
For Browser, [install from a checkout](#install-from-a-checkout). For Workflows, use [its own release tag](workflows/README.md) or a checkout. With Pi Roam running, you can also install the Git source from a terminal.

```sh
pi-roam plugin install git:github.com/thehumanworks/pi-roam-plugins
```

To install and update a plugin individually, use its npm source in **Add plugin** or run the corresponding command.

```sh
pi-roam plugin install npm:@nothumanwork/pi-roam-keep-awake
pi-roam plugin install npm:@nothumanwork/pi-roam-scheduled-tasks
pi-roam plugin install npm:@nothumanwork/pi-persistent-reasoning@^0.3.0
```

## Install from a checkout

```sh
nix run .#setup    # once, and after a dependency changes
```

Then add each folder in Pi: **Plugins → Add plugin**, with the folder's full path. Pi loads the working tree, so an edit
is live after **Apply** on the Plugins page.

Browser runs Chrome in the background on the computer running Pi. Open **Browser** or **+ → Browser** beside a chat.
Every session starts with the same **Default** profile. Use the key beside the address to save or fill a login.
You can share a tab with that session’s agents after signing in. No desktop window or Chrome extension is needed.

For Pi CLI, run `pi install "$PWD/persistent-reasoning"` or `pi install "$PWD/swarm"` from this directory.
Use just one installation per host.

`nix build .#browser`, `nix build .#keep-awake`, `nix build .#persistent-reasoning`, `nix build .#scheduled-tasks`, `nix build .#swarm` and `nix build .#workflows` make the same
folders without the tests, dependencies included, for a computer without this checkout.

## Work on them

The root Nix commands check all six plugins. See [Swarm verification](swarm/README.md#verify-a-checkout) for the TLA+ checks and optional live tests. For additional Persistent reasoning tests, see its
[development instructions](persistent-reasoning/README.md#verify-a-checkout). Versions are pinned in `flake.lock` and the `package-lock.json` files.

| Command | What it does |
| --- | --- |
| `nix run .#setup` | Installs the pinned npm packages into the working tree |
| `nix run .#format` | Formats the code (`nix fmt` formats the Nix files) |
| `nix run .#check` | Types, lint and Pi Roam's own plugin rules |
| `nix run .#test` | Offline tests excluding real browsers |
| `npm run test:github` | Tests both Git installers in temporary profiles using tracked working files. Requires npm registry access. Add `-- --remote` to test the public GitHub repository. |
| `nix run .#test-browser` | Include browser checks with `CHROMIUM_BIN` set to a Chrome executable. The tests use disposable profiles. |
| `nix flake check` | Check and test on a clean copy, as CI should |
| `nix develop` | A shell with the tools |

The root package supplies Pi Roam and the test tools. Scheduled tasks uses [croner](https://croner.56k.guru) to read cron expressions. Swarm uses Pi Durable, Pi AI and Chord. Workflows uses [React Flow](https://reactflow.dev) for its canvas. Setup installs runtime dependencies inside each plugin folder for Roam. The root also declares Swarm's dependencies for Pi CLI Git installs.

Enable the staged Workflows checks with `git config --local core.hooksPath .githooks` and commit inside `nix develop`.
