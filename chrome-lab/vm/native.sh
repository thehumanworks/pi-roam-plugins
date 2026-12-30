#!/bin/sh
# Chrome supplies the caller's extension origin. Native-messaging frames stay on
# a distinct pipe; neither the display nor a general-purpose command is available.
set -eu
[ "${1:-}" = 'chrome-extension://ooimdopljekklhiooeolfaagkimkchhn/' ] || exit 1
exec /usr/bin/socat STDIO UNIX-CONNECT:/run/chrome-lab/extension
