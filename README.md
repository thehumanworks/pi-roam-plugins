# Pi Roam plugins

Four independent plugins for [Pi Roam](https://pi.dev/roam):

| Folder | Plugin | What it does |
| --- | --- | --- |
| [`browser`](browser/README.md) | Browser | Browse inside Pi with a shared Chrome profile and an encrypted login vault. Give an agent access to one site in one tab. |
| [`keep-awake`](keep-awake/README.md) | Keep awake | A switch that stops this computer from sleeping on its own while Pi is running |
| [`persistent-reasoning`](persistent-reasoning/README.md) | Persistent reasoning | Gives GPT-6.3 Astra a local clock and a per-turn deadline with ChatGPT sign-in. Also works in Pi CLI. |
| [`scheduled-tasks`](scheduled-tasks/README.md) | Scheduled tasks | Prompts that run by themselves, once or on a schedule |

## Install

### Pi CLI

Install Persistent reasoning without Pi Roam (Node 22.19+):

```sh
pi install npm:@nothumanwork/pi-persistent-reasoning
```

To follow this repository instead, use `pi install git:github.com/thehumanworks/pi-roam-plugins`
(Node 26.15.1+). Choose one source. Both load only [Persistent reasoning](persistent-reasoning/README.md#pi-cli)
in Pi CLI. Run `/persistent status` in a new Pi session to check the installation.

### Pi Roam

In **Plugins → Add plugin**, enter `git:github.com/thehumanworks/pi-roam-plugins` for Keep awake,
Scheduled tasks and Persistent reasoning. You can switch each plugin on or off separately.
For Browser, [install from a checkout](#install-from-a-checkout). To install the Git source from a terminal, run

```sh
pi-roam plugin install git:github.com/thehumanworks/pi-roam-plugins
```

To install and update a plugin individually, use its npm source in **Add plugin** or run the corresponding command.
Choose either the Git source or the individual packages to avoid duplicate plugins.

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

To use Persistent reasoning in Pi CLI too, run `pi install "$PWD/persistent-reasoning"` from this directory.
Use just one installation per host.

`nix build .#browser`, `nix build .#keep-awake`, `nix build .#persistent-reasoning` and `nix build .#scheduled-tasks` make the same
folders without the tests, dependencies included, for a computer without this checkout.

## Work on them

The root Nix commands check all four plugins. For additional Persistent reasoning tests, see its
[development instructions](persistent-reasoning/README.md#verify-a-checkout). Versions are pinned in `flake.lock` and the `package-lock.json` files.

| Command | What it does |
| --- | --- |
| `nix run .#setup` | Installs the pinned npm packages into the working tree |
| `nix run .#format` | Formats the code (`nix fmt` formats the Nix files) |
| `nix run .#check` | Types, lint and Pi Roam's own plugin rules |
| `nix run .#test` | Every test but those in a browser |
| `nix run .#test-browser` | Those too: set `CHROMIUM_BIN` to a Chrome executable. The Browser plugin tests run headlessly with disposable profiles. |
| `nix flake check` | Check and test on a clean copy, as CI should |
| `nix develop` | A shell with the tools |

Pi Roam and the test tools are the root's `package.json`. A plugin's own dependencies are installed in its own folder,
where Pi looks for them: `scheduled-tasks` has one, [croner](https://croner.56k.guru), which reads cron expressions.
