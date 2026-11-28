---
title: Move a machine to forest.json
description: Fold the old per-service config files and state into ~/.oakgreen, and give forest.json its projects map, with oakgreen config migrate.
sidebar:
  order: 3
---

Do this once on a machine set up before `~/.oakgreen/forest.json` existed: one with `~/.cambium`, `~/.mycelium`, `~/.canopy`, `~/.config/graft` or `~/.oakgreen/proxy.json`. Until then, each service that finds only its old files exits with a message naming `oakgreen config migrate`.

Do it too when `forest.json` still lists repositories the old way: `cambium.repos`, `mycelium.repo` or `canopy.repos`. Every service refuses that shape, and `oakgreen doctor` fails `forest.json shape`. `oakgreen update` runs the migration for you; on that kind of machine it is all you need.

1. Update the stack:

   ```sh
   oakgreen update
   ```

2. Preview the move. It changes nothing:

   ```sh
   oakgreen config migrate --dry-run
   ```

   Each line is a section folded into `forest.json`, a reshaping of it (`reshape`, `repath`), the secrets going to `~/.oakgreen/env`, or a file moving under `~/.oakgreen`. When `forest.json` changes, the dry run prints it as it would read.

3. Stop the services whose files move. The dry run names any that are running. Reshaping `forest.json` alone needs nothing stopped:

   ```sh
   oakgreen stop
   ```

4. Run it:

   ```sh
   oakgreen config migrate
   ```

5. Start the services again. Agents that named an old path were removed, so this writes them afresh:

   ```sh
   oakgreen start
   ```

6. Check: `oakgreen doctor` passes `forest.json`, `env file`, `old paths` and `forest.json shape`. Running the migration again changes nothing.

## If it stops with a conflict

It changes nothing when `forest.json` already has a section it would fold in, a file already sits where one would move, or a setting has nowhere to go (mycelium sources with no `repo`, a project key already set to another value). Compare the two, keep one, remove the other, and run it again.

## If a directory is left behind

A file it does not know stays put, and its old directory with it. `oakgreen config migrate` lists it. Look inside, move what you need, remove the rest.

Layout and every moved path: [oakgreen CLI, Machine layout](/reference/oakgreen-cli/#machine-layout).
