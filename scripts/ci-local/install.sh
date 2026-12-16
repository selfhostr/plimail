#!/usr/bin/env bash
# On the build VM, from a checkout of main: copies the runner to ~/plimail-ci/bin (the PR under test never supplies the
# code that tests it) and, with --service, installs and starts the systemd --user unit.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p ~/plimail-ci/bin ~/.config/plimail-ci ~/.config/systemd/user
cp "$HERE"/{lib.sh,run.sh,watch.sh} ~/plimail-ci/bin/ && chmod +x ~/plimail-ci/bin/*.sh
if [ "${1:-}" = --service ]; then
  [ -s ~/.config/plimail-ci/token ] || { echo "put the GitHub token in ~/.config/plimail-ci/token (chmod 600) first" >&2; exit 1; }
  cp "$HERE/plimail-ci-watch.service" ~/.config/systemd/user/
  systemctl --user daemon-reload && systemctl --user enable --now plimail-ci-watch
  loginctl enable-linger "$USER" || echo "could not enable linger: the service stops when the last session closes" >&2
fi
