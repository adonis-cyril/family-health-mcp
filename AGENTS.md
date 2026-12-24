# Setup guide for AI agents

You are reading this because a person gave you this repository and wants to ask their AI apps about their own health data. Do the setup for them, start to finish. Ask only for what only they can do.

**What you are building:** phone or wearable → Google Health app → Google Health API → a small server on the person's own Cloudflare account → any AI app that supports remote MCP servers. The server only reads, and it stores no health data. It keeps who is connected and their encrypted Google sign-ins.

## 0. Check that you can do this job

You need a terminal, local files and Node.js 22.19.0 or newer. Test this now with `node -v`, `npm -v` and `git --version`.

If something is missing, install [Node LTS](https://nodejs.org/en/download) or [Git](https://git-scm.com/downloads), open a new terminal and check again. On macOS, finish any Command Line Tools prompt. On Windows, if PowerShell blocks `npm` or `npx`, use `npm.cmd` and `npx.cmd`. Replace every `<placeholder>` below before you run a command.

If you have no terminal on the person's own computer, **stop here**. You are probably running in a phone app or a website. Tell the person: "Please open this on a laptop or desktop computer. In the Claude desktop app use the Code tab (Claude Code). In the ChatGPT desktop app use Codex. Then give me this same link again." A web or phone chat cannot finish this setup. The computer is only needed for the setup. Afterwards it also works on the phone, in apps that support it.

## 1. Ask once, then work

Ask these together in one message:

1. Whose data should be connected, and is each phone an iPhone or an Android?
2. Which Google account does each person use, or want to use, in the Google Health app? It must be a personal account of an adult. Google Workspace (work or school) accounts do not work.
3. Do they already have a Cloudflare account? A free one is enough.
4. Which AI apps do they want to use this in?

In the same message, tell them the following in your own words. It is information, not a warning, so keep it short:

> Everyone you connect shares one server. Anyone who can use the server can read the data of everyone on it. If you want some people kept separate, I can set up a second server for them. That is also free.

If they want separation, see [Separate servers](docs/CLOUDFLARE.md#separate-servers).

## 2. Rules while you work

- **Never ask for a password, client secret, token or access code in chat, and never print one.** `npm run setup` moves secrets between files and Cloudflare without showing them. Do not open `.access-code` or the Google client file yourself.
- The person must do these things: sign in, accept terms, approve permission screens and type the access code. You do everything else.
- If you can control a browser, open each page and do the clicking after they sign in. If you cannot, give them one step at a time with the direct link and the exact button names.
- Buttons get renamed. If a page looks different from this guide, trust the page and the official docs linked here.
- After each step, check that it worked before you go on.
- Do not commit anything to a public repository. Do not use `wrangler deploy --temporary`: that server disappears after an hour.

## 3. Get the phone data flowing

Start this first, because the first sync can take a while. Each person does this on their own phone. Full steps for iPhone, Samsung and other Android phones: [docs/PHONES.md](docs/PHONES.md).

In short: install **Google Health**, sign in with the Google account from step 1, then turn on the sync with Apple Health (iPhone) or Health Connect (Android). A Fitbit or Pixel Watch is optional.

**Done when:** the person can see a recent reading they expect to share in Google Health. A person without a step source can use another metric.

## 4. Put the server on Cloudflare

Account creation, limits and problems: [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md). Skip the clone if you are already inside this repository.

```bash
git clone https://github.com/adonis-cyril/family-health-mcp.git
cd family-health-mcp
npm ci
npm test
npx wrangler whoami      # if not signed in: npx wrangler login
```

Check that this is the right account. If it already has a Worker called `my-family-health` that you do not know, change `name` in `wrangler.jsonc` first, because a deploy replaces a Worker with the same name.

```bash
npm run deploy
```

The deploy prints an address like `https://my-family-health.<their-name>.workers.dev`. This is the **server address**. The storage it needs is created by itself.

**Done when:** `npm run setup -- check <server address>` prints PASS for everything except "All four secrets are set". That one passes after step 6.

## 5. Set up Google Cloud

This is the longest step. Follow [docs/GOOGLE.md](docs/GOOGLE.md) exactly. These are the choices that matter:

| Question | Answer |
| --- | --- |
| Which API? | Google Health API (`health.googleapis.com`) |
| Internal or External? | **External**. Internal is for Workspace accounts, which Google Health does not support. |
| Testing or Production? | **In production**. In Testing, every sign-in dies after 7 days. |
| Add test users? | Not needed in production. |
| Submit for Google's verification? | No. Google does not require it for fewer than 100 users. They see one warning screen. |
| Which OAuth client type? | **Web application** |
| Redirect address? | `<server address>/google/callback`, exactly |
| What about the client secret? | Google shows it once. Download the JSON file and let the setup script upload it. |

**Done when:** the client JSON file is on this computer and the Audience page says "In production".

## 6. Upload the secrets

```bash
npm run setup -- secrets "<path to the downloaded client_secret JSON file>" <server address>
npm run setup -- check <server address>
```

This also creates the **access code** and saves it in the file `.access-code`. It is the second lock: a leaked server address is useless without it. Tell the person where the file is, and ask them to open it themselves and save the code in their password manager. In Finder on a Mac, Command+Shift+Period shows hidden files. After all checks pass, delete the Google JSON file. If the upload was interrupted, see [recovery](docs/CLOUDFLARE.md#recover-setup).

**Done when:** every line of the check says PASS.

## 7. Connect it to yourself

Use the address ending in `/mcp`. Run only the pair for the app you are in. For a second server use a different connector name.

```bash
# Claude Code
claude mcp add --transport http --scope user family-health <server address>/mcp
claude mcp login family-health

# Codex
codex mcp add family-health --url <server address>/mcp
codex mcp login family-health
```

A browser page opens and the person types the access code. You may need to restart your session before the tools appear.

**Done when:** you can call `health_people`. An empty list is right at this point.

## 8. Connect each person

1. Call `health_connect_link` with a name such as "Mom". It returns a private link that works once for 3 days. Only the newest link for a name works. The owner forwards it privately.
2. That person opens it on any device, picks the Google account from step 1, and **ticks every box** they want to share. They should finish in the same browser within 30 minutes.
3. Google shows "Google hasn't verified this app". That is expected: it is their own private app. They choose **Advanced**, then **Go to … (unsafe)**.

Repeat this for everybody. There is no code to change and nothing to deploy again. Up to 100 Google accounts can ever connect to one Google project.

**Done when:** `health_people` lists everyone. `missing_permissions` shows boxes that were not ticked: fine if on purpose, otherwise send a new link for the same name. `needs_reconnect` means the Google sign-in ended: also a new link.

## 9. Prove it with real data

For each person, call `health_daily` for `steps` over the last 7 days and `health_points` for `sleep`. Show them the numbers and ask whether they match the phone. A missing day means "no data", not zero. If nothing comes back, go to [docs/PHONES.md](docs/PHONES.md#nothing-shows-up).

## 10. Add it to their other AI apps

What you added in step 7 lives on this computer only. **The websites and phone apps do not inherit it.** Add the server once in each account: [docs/AI_APPS.md](docs/AI_APPS.md) covers Claude, ChatGPT, Gemini, Grok and others.

**Done when:** a new chat in each app can answer "How did I sleep last night?"

## 11. Offer what comes next

Tell them this can also run by itself, then offer to set up one of these with them: [docs/AUTOMATIONS.md](docs/AUTOMATIONS.md).

- **On a schedule:** a morning summary, a weekly family report, or "tell me if Mom's tracker has not synced for two days".
- **On an event:** an agent wakes up only when a heart rate leaves the normal range. This is an experimental extra, needs a few more steps, and is not a medical alarm.

## 12. Finish

Give them a short summary: the server address, where the access code is, who is connected, which apps have it, and these three facts:

- To add or reconnect someone, ask any connected AI for a health connect link.
- To remove someone, ask any connected AI to disconnect them.
- If the access code leaks, run `npm run setup -- new-code` in this folder. Every app is signed out until it gets the new code. Links that were not used yet stop working too.

---

## When something fails

| What you see | What it means |
| --- | --- |
| Sign-in stops working every 7 days | The Google app is still in Testing. Publish it, then reconnect each person. |
| `redirect_uri_mismatch` | The redirect address in Google differs from `<server address>/google/callback`. It must match exactly, with no slash at the end. |
| `access_denied`, or "app is being tested" | The app is in Testing and this account is not a test user. Publish it. |
| `org_internal` | The app is Internal. It must be External. |
| `client_user_mismatch` | The project is in Google's Personal mode, which allows one account only. Create a new External project. |
| "has no Google Health profile" | That person has not signed in to the Google Health phone app with this account yet. |
| Google blocks the app completely | The account may be a Workspace account, a supervised child account, or in Google's Advanced Protection. Use another one. |
| `Google Health API 403` that mentions the API | The Google Health API is not enabled in this project, or was enabled a minute ago. |
| "Not set up yet" | The secrets are not uploaded. Go back to step 6. |
| The app asks to connect again | The access code changed, or the app was not used for 90 days. |

## Working on the code

- `src/worker.mjs` routes requests. `sign-in.mjs` is the access code page. `google.mjs` handles Google sign-in and API calls. `family.mjs` is the Durable Object that stores people, invitations and queued alerts, and `people.mjs` is the way to it. `tools.mjs` defines the MCP tools. `data-types.mjs` lists what Google Health can return. `alerts.mjs` is the optional event part.
- Run `npm test` and `npm run test:runtime` before you deploy a change. The second one runs the built server in Cloudflare's local runtime. Neither needs an account.
- Keep it read-only: every Google permission asked for ends in `.readonly`, and `googleRequest` refuses anything but reads.
- Keep tool inputs flat. Gemini rejects free-form objects.
- Never log tokens, codes, emails or health values.
