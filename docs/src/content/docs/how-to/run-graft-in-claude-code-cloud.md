---
title: Run graft in Claude Code cloud environments
description: Give cloud sessions the App's credentials and graft itself, so agents publish as the App from claude.ai.
sidebar:
  order: 3
---

A cloud session starts from a fresh VM with no `~/.oakgreen`, so the App's key comes from the environment instead of a file.

## Before you start

- The repository is already set up with `graft setup project`, and its `.claude/settings.json` is on the base branch. Cloud sessions read it as they start.
- You have the App's id and its private key file (`~/.oakgreen/graft/apps/<slug>/app.json` and `private-key.pem` on the machine that ran `graft setup app`).

## Steps

1. Encode the key on one line:

   ```sh
   base64 < ~/.oakgreen/graft/apps/<slug>/private-key.pem | tr -d '\n'
   ```

2. In the cloud environment's settings, add the variables:

   ```sh
   GRAFT_APP_ID=123456
   GRAFT_PRIVATE_KEY=<the line from step 1>
   GRAFT_APP=<slug>
   ```

3. Paste [`examples/claude-code-cloud-setup.sh`](https://github.com/oakgreencc/monorepo/blob/main/packages/graft/examples/claude-code-cloud-setup.sh) into the environment's setup script. It installs graft globally. Add your project's own toolchain at the end.

4. Keep network access at **Limited** with package managers allowed, or wider. graft needs `registry.npmjs.org` to install and `api.github.com` to act.

5. Start a session and run `graft doctor`. Every line should be ok; `origin` shows as the cloud git proxy.

:::caution
Anyone who can use the environment can read its variables, the key included. Install the App only on the repositories that environment works, with the permissions graft asks for and no more.
:::

## What differs from a local machine

- `origin` is a git proxy on the VM's loopback, not `github.com`. graft reads the repository name from it, and raw `git fetch` goes through it.
- The setup script runs before the environment's variables are set, so it cannot check the credentials. `graft doctor` in the session does.
- Only skills committed under the repository's `.claude/skills/` load. Commit the graft skill there if agents need it.
