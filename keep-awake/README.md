# Keep awake

A switch that stops this Pi's computer from going to sleep on its own while Pi is running, so agents keep working and
scheduled tasks start on time. Off until you turn it on.

## Install

```sh
pi-roam plugin install npm:@nothumanwork/pi-roam-keep-awake
```

## Use

- **Settings → This Pi → Keep awake** turns it on and off. The line under it says what it does now.
- In the command menu (⌘K): **Keep this computer awake** and **Let this computer sleep**.

Only an owner of the Pi sees it. The choice is kept when Pi restarts, and it works with no page open.

## What it does and doesn't

- It stops the sleep that comes from being idle. The screen can still turn off.
- It doesn't stop you: closing a laptop's lid, choosing Sleep or running out of battery still puts it to sleep.
- It ends with Pi. If Pi stops or crashes, the computer sleeps as usual again.
- It keeps awake the computer Pi's server runs on, not a machine reached over SSH.

## How

It runs the system's own program for this and follows Pi's process with it: `caffeinate -i` on macOS, `systemd-inhibit`
on Linux. If that program ends, the row says why and it is tried again. On other systems the row says it isn't
available. The Linux command has not been tried on a Linux computer yet.

To see it on macOS: `pmset -g assertions | grep caffeinate`.
