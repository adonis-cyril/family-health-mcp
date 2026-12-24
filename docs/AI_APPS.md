# Add the server to your AI apps

You need two things each time:

- the connector address: `<server address>/mcp`
- the access code, from `.access-code` or your password manager

A connector added in Claude Code or Codex lives on that computer. Websites and phone apps have their own list, so add it there once per account. After that, Claude and Gemini also have it on the phone. ChatGPT has it on the web only.

Each family member can add the same address to their own AI account with the same code. They do not sign each other out.

## Claude (web, desktop and phone)

1. Open [claude.ai → Connectors](https://claude.ai/customize/connectors).
2. Press **+ Add**, then **Add custom connector**.
3. Paste the address and press **Continue**. Leave the sign-in method on **OAuth** as detected, then press **Add**.
4. Press **Connect** and type the access code.

The free plan allows one custom connector. On Team and Enterprise plans an owner has to add it. ([Claude's page](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp))

## ChatGPT (web)

1. Open [chatgpt.com/plugins](https://chatgpt.com/plugins) on the web.
2. Press the plus button, then **Add custom MCP server**.
3. Enter the name "Family Health", paste the address, and choose **OAuth**.
4. Tick **I understand and want to continue**, press **Create as a plugin**, install it, and type the access code when asked.
5. In a new chat, type `@` and pick it.

OpenAI supports custom servers on the web only for now. Whether you see the option depends on your plan and workspace. ([OpenAI's page](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt))

## Gemini, Grok and others

- **Gemini:** on the web, open **Settings → Connected Apps → Custom apps → Add a custom app**, paste the address and choose **Next**. Google offers this [in the US only for now](https://support.google.com/gemini/answer/17209137), for personal accounts of adults. Elsewhere, look for Developer Mode in the settings.
- **Grok:** open [Connectors](https://grok.com/connectors), then **New Connector → Custom**, and paste the address. Grok Bot can add it when you ask it to. ([Grok's page](https://docs.grok.com/grok/connectors))

Any other app works if it supports **remote MCP servers over HTTP with OAuth**. Apps register themselves, so leave client ID and secret empty if an app shows those fields. Never enter the Google ones there.

## Good to know

- Set the read tools to "always allow" if the app keeps asking. Keep asking on for `health_connect_link` and `health_disconnect`.
- The first question can be simple: "Who is connected to Family Health, and how did each of us sleep this week?"
- Whatever an app reads goes to the company behind that app, under its privacy settings.
- If the sign-in window does not open, allow pop-ups for that site.
