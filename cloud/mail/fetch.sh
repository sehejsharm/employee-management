#!/bin/sh
# fetch.sh <folder> [commit] - puts Mail Merge's code there, with the Workspace sign-in added
set -eu
here=$(cd "$(dirname "$0")" && pwd)
git clone -q https://github.com/Lopezzz56/Fr-Mailer "$1"
cd "$1"
git checkout -q "${2:-$(cat "$here/version")}"
# Once that repository has the sign-in itself, there is nothing to add.
[ -f src/shared/hub.ts ] || git apply --3way "$here/workspace-sign-in.patch"
