# Set up Cloudflare

Cloudflare runs the server, so it works when your computer is off. The free plan is enough.

## Create an account

1. Go to [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up). Use an email and password, or sign in with Google or Apple. Do not add a card or a domain.
2. Open the confirmation email and press the link. Deploys fail until the email is confirmed.
3. Open [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) once. A new account gets its free `workers.dev` address there. You can change the name now. If you change it later, the server address changes too.
4. Once the repository is cloned and `npm ci` finishes, run `npx wrangler login` if needed and press **Allow** in the browser.

If `npx wrangler whoami` shows more than one account, choose one and set it for every command: `export CLOUDFLARE_ACCOUNT_ID=<id>` (PowerShell: `$env:CLOUDFLARE_ACCOUNT_ID="<id>"`).

## Deploy

```bash
npm ci
npm run deploy
```

The first deploy also creates the storage: one KV namespace and one Durable Object. To update later, run `git pull`, `npm ci`, `npm test` and `npm run deploy`. Secrets and connected people stay.

If the name `my-family-health` is already used by another Worker in this account, change `name` in `wrangler.jsonc` **before** the first deploy. Otherwise the deploy replaces that Worker.

## What is stored

| Where | What |
| --- | --- |
| KV | The sign-ins of AI apps |
| Durable Object | Each person's name, email, Google Health ID and permissions, their Google sign-in encrypted with `TOKEN_KEY`, and open invitations |
| Secrets | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TOKEN_KEY`, `ACCESS_CODE` |
| Nowhere on the server | Health readings. They are read from Google when an app asks, and passed on. What an AI app has read can stay in its chat history. |

## How the access works

There are two separate locks:

1. **AI app → server.** The app must sign in with the access code. Without it, the address answers nothing about anyone. Each sign-in ends when it is unused for 90 days or when the code changes.
2. **Server → Google.** Each person agrees on Google's own page and can take that back at [myaccount.google.com/connections](https://myaccount.google.com/connections).

Anyone with the access code can read everyone on this server. They can also invite and disconnect people. Share the code the way you would share a house key.

## Free plan limits

The free plan allows 100,000 requests, 100,000 storage reads and 1,000 storage writes a day. One question to an AI is usually a few requests and a few reads. A family stays far below this. The public pages have a rate limit, so a stranger cannot easily use it up.

## Separate servers

To keep some people apart, give them their own server. This is the simplest way and also free.

1. Clone the repository again into a second folder.
2. In `wrangler.jsonc` there, change `name`, for example to `parents-health`. Make sure `kv_namespaces` has no `id`.
3. Do steps 4 to 10 of [AGENTS.md](../AGENTS.md) there, with a **new Google project**. In a shared project, disconnecting a person from one server would also cut them off from the other, and alerts would go to both.

The two servers share nothing: not the storage, not the access code, not the people.

## Recover setup

- A repeated secrets upload preserves `TOKEN_KEY` and `ACCESS_CODE`. If the local file is gone, use the password manager. If the code is lost, run `npm run setup -- new-code` in the verified Worker folder. This signs out all apps and invalidates invitations.
- If an upload was interrupted, there may be a second file, `.access-code.pending`. The owner tries that code at sign-in. If it works, rename the file to `.access-code`. If it does not, delete it and run the command again.
- If `TOKEN_KEY` is missing on an existing deployment, restore it from a private backup if available. Replacing it will require every person to reconnect.

### One server, divided

It is also possible to divide one server, with one access code per group. That means storing the group in `props` in `src/sign-in.mjs` and using a separate Durable Object name per group in `src/people.mjs`. Do this only if two servers will not do, and write tests that prove one group cannot read the other.

## Problems

- **"You need a workers.dev subdomain":** open Workers & Pages in the dashboard once, then deploy again.
- **The new address does not open:** wait a minute. New addresses take a moment.
- **Something fails inside the server:** run `npx wrangler tail --format pretty`, repeat the action and read the error. Logging is off by default because logs can hold invitation links and one-time Google codes, so do not share the output.
- **Remove everything:** disconnect each person first, then run `npx wrangler delete`, and delete this server's KV namespace and Google project in their dashboards. Turn alerts off first if you use them.
