#!/usr/bin/env bash
# Setup script for a Claude Code cloud environment that works a repository with graft.
#
# Paste this into the environment's "Setup script" field. It runs as root on
# Ubuntu, once per new environment snapshot, BEFORE the environment's variables
# are set: anything it needs is set here, not in the Environment variables box.
#
# The App's credentials go in the Environment variables box instead (.env format):
#
#   GRAFT_APP_ID=123456
#   GRAFT_PRIVATE_KEY=<base64 < private-key.pem | tr -d '\n'>
#   GRAFT_APP=your-app-slug        # optional: names the App in messages
#
# Anyone who can use the environment can read those values. Give the App only
# the repositories and permissions this environment's sessions need.
#
# The repository's own .claude/settings.json (written by `graft setup project`)
# supplies graft's hooks and git config; cloud sessions read it as they start.

set -euo pipefail

# Pin a version for reproducible snapshots; "latest" follows releases. Bumping
# it changes the script, which rebuilds the cached snapshot.
GRAFT_VERSION="latest"

# --- graft -------------------------------------------------------------------
# On PATH for the hooks and the git credential helper, which call it by name.
npm install -g "@oakgreencc/graft@${GRAFT_VERSION}"
graft --version

# --- the agent skill (optional) ------------------------------------------------
# Cloud sessions load skills committed under the repository's .claude/skills/,
# not user-level ones. Commit the graft skill there, or uncomment this to write
# it to the session user's home in the snapshot.
# npx -y skills add oakgreencc/monorepo -g || echo "graft skill not installed; continuing" >&2

# --- the repository's own toolchain --------------------------------------------
# Node 22, npm, pnpm, yarn and bun are preinstalled. Add what your project
# needs beyond that here, e.g.:
# corepack enable
# apt-get update && apt-get install -y --no-install-recommends <package>

exit 0
