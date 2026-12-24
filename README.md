# Family Health MCP

Your phone or watch already collects health data through Apple Health, Samsung Health, Fitbit, and so on, and the Google Health app can pull that in. I made this small private server so your AI app can read it. You can ask Claude, ChatGPT, Gemini, or Grok things like "how did I sleep this week?" or "is Mom walking less than last month?" Later on, you can also have your AI send a summary every morning, though remember that this is not medical advice.

You do not have to set any of this up by hand. Open Claude Code in the Claude desktop app or Codex in the ChatGPT desktop app on a laptop, because the phone app and the website cannot do the setup. Paste the text below into the agent and it will read the instructions in AGENTS.md and do the work for you. All you do is sign in to a few things and press allow.

```
Set this up for me, start to finish: https://github.com/adonis-cyril/family-health-mcp
Read AGENTS.md first and follow it.
```

Everything runs on your own free Cloudflare and Google accounts. The server can only read your health data and cannot change it, and it is locked with a private code so somebody who finds the link gets nothing. Your whole family can connect to one server, and everyone who has access can see everyone else's data on it. If you want some people separate, ask the agent to make a second server.
