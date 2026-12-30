# Chrome Lab

Open **Chrome Lab** from Pi’s app switcher or choose **+ → Chrome Lab** in a chat. Select **Connect to Chrome**.
You see Google Chrome’s own tabs, address bar, extensions and dialogs inside Pi. No browser window opens on the Mac.

**Use sample data only.** This prototype has a separate, disposable Linux profile. Do not sign in to real accounts,
enter passwords or connect a vault. The Chrome Web Store displayed the real 1Password installation prompt in Pi.
We cancelled it. Signing in, unlocking a vault and using the Mac’s Touch ID have not been tested.

## Try it

1. Type a short sample in **Sample note** and select **Save note**. Choose **+ Demo tab** to see it again. If an
   extension popup is still open, dismiss it first. The sample and installed extensions survive a VM restart.
2. In Chrome, use the extensions button next to the address bar to see **Share with Pi**. A sheet from Chrome or the
   Web Store is part of the guest screen, not a Pi permission prompt. You can cancel it inside Pi.
3. Choose **Disconnect** before moving from the standalone app to a chat. The next viewer sees the same desktop,
   including its open tabs. There is one viewer at a time, not a new tab per chat. All Pi owners can use this profile.

The viewer fits the entire desktop to a narrow pane. **Actual size** lets you drag to pan and tap to click. Choose
**Fit to pane** to restore the whole toolbar. On a phone, tap a field and select **Keyboard**, enter sample text,
then choose **Type**. **Enter** sends a separate key. Chrome runs on Linux, so its shortcuts use Ctrl. Some keys
may be intercepted by the device displaying Pi. The Mac’s clipboard is not shared.

## Try the agent tools

Only a chat pane can share. The app alone never grants access.

1. In that chat, open **+ → Chrome Lab**, connect and select the local demo at `http://127.0.0.1:8765/`.
2. Choose **Share demo** in the footer. This invokes **Share with Pi** in Chrome (Ctrl+Shift+Y). In its popup,
   check the address and choose **Share this tab**.
3. Within 60 seconds, choose **Allow for 30 min** below the desktop in Pi. Before this second approval the tools
   return `manual`. You can also choose **Decline**.
4. Ask that chat: “Use Chrome Lab to save ‘Meet at noon’ as the sample note.” The agent can read visible text,
   scroll, edit the marked sample field and press **Save note**. Text it reads can reach the model and transcript.
5. Choose **Stop sharing** or **Disconnect**. Closing the viewer, changing tabs, reloading the page, losing access
   to the display or reaching the time limit also ends the grant. A new connection requires fresh approval.

Other sessions get `manual` even while sharing. Other websites, browser settings, sign-ins and verification steps
are for the human only. The demo tools do not offer navigation, screen access, arbitrary JavaScript, browser debugging,
clipboard access or extension controls. Chrome Lab does not attempt to bypass verification or guarantee site acceptance.
For general page tools and separate or temporary profiles, use the independent [Browser](../browser/README.md) plugin.
The two plugins do not share Chrome data or saved logins.

## Set up a new lab

Skip this section if the lab is already set up. The Pi server must run under the same Mac user as the VM. Use Apple
silicon, Lima 2.x with `limactl` on PATH, Node 26.15.1 or newer and Pi Roam 1.10 or 1.11. Pi needs HTTPS or a local
secure context. The VM uses 3 virtual CPUs, 3 GiB of RAM and a sparse 12 GiB disk (about 2.5 GiB used in this test).

1. From the repository root, install the plugin’s own dependency and provision the guest:

   ```sh
   cd chrome-lab
   npm ci --omit=dev --legacy-peer-deps --ignore-scripts
   ./lab setup
   ```

   The first run downloads a pinned Debian ARM64 image, installs the Linux desktop packages and stable Chrome from
   signed repositories, and starts the desktop. Wait for **Chrome Lab display ready.** The repository’s root setup
   does not provision this experimental plugin. No Mac home folder is mounted in the VM.
2. In **Plugins → Add plugin**, add this `chrome-lab` folder by its absolute path, **not** the repository root.
   The plugin needs **Harness**, **Transcript** and **Sign-in**. You do not need to restart or reinstall Browser.
3. To enable the demo in a fresh guest, connect inside Pi. In the **guest** address bar open `chrome://extensions`.
   Turn on **Developer mode**, choose **Load unpacked**, and select `/opt/pi-lab/extension/` in the Linux file
   picker. Ctrl+L lets you type the path. Check the extension is **Share with Pi**, ID
   `ooimdopljekklhiooeolfaagkimkchhn`. Do not load this extension in your everyday browser.
4. Open the demo again. If the shortcut is unavailable, invoke **Share with Pi** from Chrome’s extensions menu.
   If **Share this tab** is unavailable, check the exact demo address, close the popup and reconnect in the chat.

## Stop, update or remove it

Run these commands from this folder. Disconnect and finish any edits before restarting, deploying or stopping. They
close guest tabs. **Disconnect** alone leaves the VM and Chrome running. Stopping Pi does not stop Lima.

| Command | What it does |
| --- | --- |
| `./lab status` | Shows `Running` or `Stopped` for the dedicated Lima instance `desktop`. |
| `./lab stop` | Shuts down the VM, releases its RAM and retains the profile. |
| `./lab start` | Starts that VM again. Wait for **Chrome Lab display ready.** then select **Reconnect** in Pi. |
| `./lab restart` | Restarts the guest desktop and returns Chrome to the demo. Use this if the window is lost. |
| `./lab deploy` | Copies the guest scripts and extension from this folder into the running VM, then restarts Chrome. |
| `./lab setup` | On an existing lab, reruns package installation and deployment. The guest requires its own updates. |

To remove the prototype, remove the **Chrome Lab** source from Pi, run `./lab stop`, then run
`./lab delete --erase-profile` **only if you want to erase the VM and all its profile data**. This is not secure
erasure. Lima can retain configuration and cached images outside the instance. Removing the Pi plugin alone does not
delete the VM. The script sets `LIMA_HOME` to `~/.pi-chrome-lab` so it does not operate on your usual Lima instances.

## What separates people and agents

- Pi authenticates the owner twice: when issuing a short-lived, single-use display URL and at socket connection.
  The server follows owner access and the specific sign-in. The display and input travel on a private socket over
  Lima’s existing SSH connection. TigerVNC does not listen on TCP. No Mac display or host clipboard is attached.
- The Debian guest runs ordinary sandboxed Chrome as `viewer`, without a Chrome debugging port. The browser user’s
  network rules allow the demo, local DNS and public IPv4 web traffic on ports 80/443. Private networks, most local
  services and IPv6 are blocked. Downloads and profile files stay in the guest. Closing Chrome relaunches the demo.
- The unpacked extension uses `activeTab`, `scripting` and native messaging. It checks the exact local URL, tab,
  window, document and marked controls. The server derives the session from Pi’s worker identity. The grant stays
  in memory and does not follow the profile. A broken network link can take up to about 30 seconds to be detected.
- These checks restrict **Chrome Lab’s tools**. They cannot constrain unrelated tools with shell or administrator
  access to the Mac, other trusted Pi plugins or a compromised guest. The profile is not an encrypted vault. Do not
  use the prototype with sensitive data or install untrusted extensions.

## Verify a change

Install the repository’s development dependencies at the root and the plugin’s own dependency as above. From this
folder, `npm run check` runs TypeScript, Biome and Pi’s plugin validator. `npm test` runs the extension, permission,
framing, sizing and Pi server tests. `shellcheck lab vm/*.sh` checks the scripts.

The full test uses a separate headless Pi **test viewer** with temporary sign-ins and two test sessions. It uses the
real guest, changes the sample note and needs an idle test profile with **Share with Pi** loaded. Do not run it
against a personal profile. Close any other viewer first. From this folder on the Mac:

```sh
./lab restart
PI_ROAM_BROWSER_TESTS=1 PI_CHROME_LAB_VM=1 \
  CHROMIUM_BIN='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm test
```

For a persistence check, save a unique sample note, run `./lab stop` and `./lab start`, then reconnect. Confirm the
note is still present, the extension popup opens and the footer says **Agent access off**. For a Web Store check,
open the official 1Password listing from the demo, select **Add to Chrome** and **Cancel** the confirmation.

The viewer bundles [noVNC 1.5.0](https://github.com/novnc/noVNC/tree/v1.5.0) under MPL 2.0. The version is pinned:
Pi’s module format and the desktop sizing hooks in `view.tsx` need testing before moving to a newer version.
