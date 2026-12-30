#!/bin/bash
# Guest only. Project files arrive via stdin, never a shared home or repository mount.
set -euo pipefail
[[ $(hostname) == lima-desktop && $(id -u) == 0 && -x /usr/bin/Xtigervnc ]]
systemctl stop chrome-lab.service chrome-demo.service 2>/dev/null || true
install -d -m 755 /opt/pi-lab /etc/opt/chrome/native-messaging-hosts
tar --extract --no-same-owner --no-same-permissions --directory=/opt/pi-lab
cd /opt/pi-lab
chmod -R u=rwX,go=rX vm extension
chmod +x vm/desktop.sh vm/native.sh
install -m 644 vm/native.json /etc/opt/chrome/native-messaging-hosts/com.nothumanwork.chromelab.json
install -m 644 vm/*.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now chrome-lab.service
