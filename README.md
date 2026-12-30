# Pi Roam plugins

Four independent plugins for [Pi Roam](https://pi.dev):

| Folder | Plugin | What it does |
| --- | --- | --- |
| [`browser`](browser/README.md) | Browser | Browse inside Pi with a shared Chrome profile and an encrypted login vault. Give an agent access to one site in one tab. |
| [`keep-awake`](keep-awake/README.md) | Keep awake | A switch that stops this computer from sleeping on its own while Pi is running |
| [`persistent-reasoning`](persistent-reasoning/README.md) | Persistent reasoning | Gives GPT-6.3 Astra a local clock and a per-turn deadline with ChatGPT sign-in. Also works in Pi CLI. |
| [`scheduled-tasks`](scheduled-tasks/README.md) | Scheduled tasks | Prompts that run by themselves, once or on a schedule |

Each installs, switches off and updates on its own.

## Install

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

Nix brings the tools: nothing else needs to be installed. Every version is pinned, in `flake.lock` and the
`package-lock.json` files.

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
