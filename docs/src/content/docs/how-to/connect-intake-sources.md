---
title: Connect intake sources
description: Turn Discord posts, store reviews and crash reports into q:intake issues with mycelium.
sidebar:
  order: 10
---

mycelium needs graft set up for each receiving repository, and each needs the queue labels (`oakgreen setup --repo owner/name`). One `mycelium run` serves every repository that has a `mycelium` subsection in the `projects` map of `~/.oakgreen/forest.json`.

1. Create credentials for each source in its own console:

   | Source | You need |
   | --- | --- |
   | Discord | a bot with View Channel and Read Message History (plus Send Messages, and Send Messages in Threads for forums, to answer reporters), invited to the server; its token and the channel ids |
   | App Store and TestFlight (`asc`, `testflight`) | an App Store Connect API key (key id, issuer id, `.p8`) and the app's numeric id |
   | Google Play reviews and vitals (`play`, `vitals`) | a service account with access in Play Console, its key JSON, the package name |

   For vitals, also enable the Google Play Developer Reporting API in the Cloud project and give the account **View app information (read-only)** in Play Console.

2. Put the credentials in `~/.oakgreen/env`, one `KEY=value` per line, and keep it private:

   ```sh
   MYCELIUM_DISCORD_TOKEN=...
   ```

   ```sh
   chmod 600 ~/.oakgreen/env
   ```

3. Put the rest in `~/.oakgreen/forest.json`: where each repository's intake comes from in its project's `mycelium` subsection, the Discord server in the top-level `mycelium` section:

   ```json
   {
     "projects": {
       "owner/name": {
         "mycelium": { "discordChannels": ["123456", "forum:789012"], "ascAppId": "1234567890" }
       }
     },
     "mycelium": { "discordGuild": "345678" }
   }
   ```

   `forum:<id>` marks a forum channel, which also needs `discordGuild`. One Discord bot and server serve every project; each message files into the repository whose channels it came from. Every setting, and which ones are credentials: [mycelium reference](/reference/mycelium/).

   When two projects need different credentials of one kind (two App Store keys, say), put each in `~/.oakgreen/env` under its own name and point the project at it: `"ascKeyP8": { "env": "OTHER_ASC_KEY_P8" }`. A project that names none uses the `MYCELIUM_*` key.

4. Preview each source. This plans issues and writes nothing:

   ```sh
   mycelium poll discord --dry-run
   ```

5. Start the service:

   ```sh
   oakgreen start mycelium
   ```

6. Check: `oakgreen doctor` shows a passing `mycelium <source>` line per source, and `~/.oakgreen/mycelium/logs/mycelium.log` starts with one `mycelium up:` line per repository, naming its sources.

## Answer reporters on Discord

Set `"discordNotify": true` in the project's `mycelium` subsection, then `oakgreen restart mycelium`. Reporters get one message when their issue is filed and one when it closes.

## Collect test-track feedback from Play

Play has no API for it. Set each test track's feedback URL in Play Console to a Discord forum mycelium already reads.
