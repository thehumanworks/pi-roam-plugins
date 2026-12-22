# Pi Roam plugins

Two separate plugins for [Pi Roam](https://pi.dev):

| Folder | Plugin | What it does |
| --- | --- | --- |
| [`keep-awake`](keep-awake/README.md) | Keep awake | A switch that stops this computer from sleeping on its own while Pi is running |
| [`scheduled-tasks`](scheduled-tasks/README.md) | Scheduled tasks | Prompts that run by themselves, once or on a schedule |

Each installs, switches off and updates on its own.

## Install

```sh
nix run .#setup    # once, and after a dependency changes
```

Then add each folder in Pi: **Plugins → Add plugin**, with the folder's full path. Pi loads the working tree, so an edit
is live after **Apply** on the Plugins page.

`nix build .#keep-awake` and `nix build .#scheduled-tasks` make the same folders without the tests, dependencies
included, for a computer without this checkout.

## Work on them

Nix brings the tools: nothing else needs to be installed. Every version is pinned, in `flake.lock` and the
`package-lock.json` files.

| Command | What it does |
| --- | --- |
| `nix run .#setup` | Installs the pinned npm packages into the working tree |
| `nix run .#format` | Formats the code (`nix fmt` formats the Nix files) |
| `nix run .#check` | Types, lint and Pi Roam's own plugin rules |
| `nix run .#test` | Every test but those in a browser |
| `nix run .#test-browser` | Those too: needs `CHROMIUM_BIN`, the path of a Chromium |
| `nix flake check` | Check and test on a clean copy, as CI should |
| `nix develop` | A shell with the tools |

Pi Roam and the test tools are the root's `package.json`. A plugin's own dependencies are installed in its own folder,
where Pi looks for them: `scheduled-tasks` has one, [croner](https://croner.56k.guru), which reads cron expressions.
