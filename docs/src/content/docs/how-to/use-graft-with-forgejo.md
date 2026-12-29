---
title: Use graft with Forgejo
description: Register an OAuth2 application, store its credentials, and sign in so graft can open pull requests on a Forgejo host.
sidebar:
  order: 3
---

graft can fork a Forgejo repository, publish a branch and open a pull request. It signs in as a Forgejo user through an OAuth2 application. Signing in needs macOS: the credentials live in the login keychain.

The examples use `codeberg.org`. Put your host in its place.

## Create a bot user

Use a separate Forgejo user for graft, not your own account.

:::caution
Forgejo's OAuth tokens [have no scopes](https://forgejo.org/docs/v15.0/user/authentication/oauth2-provider/). graft can do everything the user who approves can do: every repository, every organisation, every setting. A bot user limits that to what you give the bot.
:::

Commits and pull requests carry that user's name.

## Register the application

1. Sign in to Forgejo. Open **Settings → Applications → Manage OAuth2 applications**.
2. Set the redirect URI to `http://127.0.0.1/callback`. Use `127.0.0.1`, not `localhost`.
3. Clear **Confidential client**. This makes a public client, which has no secret to protect, and Forgejo then accepts any port on `127.0.0.1`.
4. Create it, and copy the client ID.

If you need a confidential client, register a fixed port instead, such as `http://127.0.0.1:8765/callback`, and copy the client secret too.

## Add the keychain entry

For a public client, the password is empty:

```sh
security add-generic-password -s graft-forgejo:codeberg.org -a <client-id> -w ''
```

For a confidential client, end the command with `-w` and nothing after it. `security` asks for the secret, so it stays out of your shell history:

```sh
security add-generic-password -s graft-forgejo:codeberg.org -a <client-id> -w
```

A host on another port keeps it in the name: `graft-forgejo:git.example.com:3000`.

## Sign in

```sh
graft forgejo login codeberg.org
```

For a confidential client, add the port you registered: `--port 8765`.

Open the printed URL in a browser where the bot user is signed in, and approve. graft refreshes the sign-in by itself from then on.

### From a remote host

If graft runs on a machine you reach over SSH:

1. Unlock its keychain: `security unlock-keychain`.
2. Run `graft forgejo login codeberg.org` there.
3. Open the URL in the browser on your own machine, and approve.
4. The browser fails to load a `127.0.0.1` page. Copy that page's full URL from the address bar.
5. Paste it into the terminal and press enter. The terminal shows nothing as you paste.

The URL works once, and only for the sign-in that is waiting.

## Check it

In a clone whose `origin` is on the host:

```sh
graft doctor
```

It names the user, and says whether graft pushes to the repository or publishes through a fork.

## Sign out

Revoke the application's access in the bot user's **Settings → Applications**. Then remove graft's copy:

```sh
security delete-generic-password -s graft-forgejo-tokens:codeberg.org
rm ~/.oakgreen/graft/forgejo/codeberg.org.json
```

See also: [what works on Forgejo](/reference/graft/cli/#forgejo), [refusals](/reference/graft/refusals/#forgejo-refusals).
