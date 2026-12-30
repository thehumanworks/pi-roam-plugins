#!/bin/bash
# Guest only. Install from signed Debian archives and Google's signed Chrome repository.
set -euo pipefail
[[ $(hostname) == lima-desktop && $(dpkg --print-architecture) == arm64 && -d /run/systemd/system ]]
export DEBIAN_FRONTEND=noninteractive
sed -i 's/^Types: deb deb-src$/Types: deb/' /etc/apt/sources.list.d/debian.sources
apt-get -o Acquire::Retries=3 update
apt-get install -y --no-install-recommends ca-certificates curl gpg
install -d -m 0755 /etc/apt/keyrings
key=/etc/apt/keyrings/chrome.asc
curl -fsSL --retry 3 https://dl.google.com/linux/linux_signing_key.pub -o "$key"
chmod 0644 "$key"
# Restrict trust to the Google Linux Packages Signing Authority, for Chrome only.
fingerprint=EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796
cat >/etc/apt/sources.list.d/lab-chrome.sources <<EOF
Types: deb
URIs: https://dl.google.com/linux/chrome/deb/
Suites: stable
Components: main
Architectures: arm64
Signed-By: $key $fingerprint
EOF
mkdir -p /etc/default
printf 'repo_add_once="false"\nrepo_reenable_on_distupgrade="false"\n' >/etc/default/google-chrome
apt-get -o Acquire::Retries=3 update
apt-get install -y --no-install-recommends google-chrome-stable tigervnc-standalone-server openbox dbus-daemon xauth x11-utils x11-xserver-utils xkb-data fonts-liberation fonts-noto-color-emoji fonts-dejavu-core socat python3 nftables
if ! id -u viewer >/dev/null 2>&1; then
    useradd --create-home --shell /usr/sbin/nologin viewer
fi
chmod 0700 /home/viewer
# No shell or administrator rights for the browser. No Mac paths in this VM.
id viewer
google-chrome-stable --version
dpkg-query -W tigervnc-standalone-server
