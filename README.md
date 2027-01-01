# Phinterpriter

**English** | [日本語](README.ja.md)

A Discord bot that lets people who write English and people who write Japanese share a channel. It
replies in Japanese to English messages and in English to Japanese ones. It translates with Gemini
on Google Cloud and runs on [Arkor](https://arkor.dev).

- Replies notify nobody, and follow the original when it is edited or deleted.
- Code, links, mentions and custom emoji come through unchanged.
- Messages in other languages, from bots, or without any words get no reply.
- A daily budget limits what it can spend on Gemini.

> [!IMPORTANT]
> Before you deploy, tell members that the bot sends messages to Google Cloud for translation.
> The bot reads every channel it can see. Grant **View Channels** only where you want it to translate.

## Set it up

You need a Discord server you manage, a Google Cloud billing account, the
[gcloud CLI](https://cloud.google.com/sdk/docs/install) and an Arkor team. Fork this repository
and clone your fork so you can run the setup script locally.

### 1. Discord

1. Create an application in the [Developer Portal](https://discord.com/developers/applications).
2. Under **Bot**, turn on **Message Content Intent**, turn off **Public Bot**, and copy the token.
3. Under **OAuth2**, make an invite URL with the `bot` scope and these permissions: **View
   Channels**, **Send Messages**, **Send Messages in Threads** and **Read Message History**. Open it
   to add the bot to your server.

### 2. Arkor

Import your copy of this repository, and choose **Configure variables and bindings before the first
deploy**. Your team ID (`team_…`) and project ID (`project_…`) are under **Settings › OIDC
federation**, which has to be on, with the **Team** issuer.

### 3. Google Cloud

The bot signs in with [OIDC federation](https://arkor.dev/docs/projects/oidc-federation), so there is
no key to create or keep. Sign in to `gcloud` and run these commands from the repository root.
Replace the sample project and billing account IDs and the two Arkor IDs with your own.

```bash
infra/setup-gcp.sh project    --project my-translator --billing-account 000000-000000-000000
infra/setup-gcp.sh federation --project my-translator --arkor-team team_…
infra/setup-gcp.sh allow      --project my-translator --arkor-project project_…
```

`federation` prints the value of `GCP_WIF_PROVIDER`. Save it for the next step.

Optionally, set a monthly limit in your billing account's currency. Google pauses Gemini for the
rest of the month when spending reaches the limit.

```bash
infra/setup-gcp.sh spend-cap --project my-translator --billing-account 000000-000000-000000 --monthly-cap 50
```

### 4. Settings

Add these environment variables to the project on Arkor, then deploy. The bot connects within a
minute.

| Name                | Value                                                                         |
| ------------------- | ----------------------------------------------------------------------------- |
| `DISCORD_BOT_TOKEN` | The bot's token. Tick **Secret**                                              |
| `DISCORD_GUILD_ID`  | Your server's ID. Messages from any other server are ignored                  |
| `GCP_PROJECT_ID`    | The Google Cloud project's ID                                                 |
| `GCP_WIF_PROVIDER`  | What `federation` printed: `//iam.googleapis.com/projects/…/providers/arkor`  |
| `MAX_USD_PER_DAY`   | Optional. The most to spend on Gemini in a day, in US dollars. `1` by default |
| `KEEP_TERMS`        | Optional. Names never to translate, separated by commas                       |

To check the setup, send “What time does the meeting start?” in a channel the bot can see.
Look for a reply in Japanese. Edit the question and check that the reply changes too.

## How it works

A single Durable Object holds a WebSocket connection to the Discord Gateway. An alarm checks it
every 30 seconds. A cron job runs every minute to start the bot after a deployment and give it a
fresh OIDC token. When the bot resumes a session after a restart, it can translate messages sent
while it was offline.

The bot keeps channel, message and reply IDs and a hash of the text for 30 days. It neither stores
nor logs the text itself.

The most a Gemini call can cost is taken from the day's budget before the call, and corrected
afterwards. Once the budget is used up, the bot stops translating until midnight in Japan.

Each member has an hourly allowance of 60,000 characters. The bot counts an extra 200 characters per
message for the translation instructions.

## Development

Use Node.js 24.10 or later and pnpm 12.15.0. Tests run locally without credentials.

```bash
pnpm install --frozen-lockfile
pnpm check  # types, lint and formatting
pnpm test   # builds the bot and runs it against stand-ins for Discord, Google and Arkor
```

See [CONTRIBUTING.md](CONTRIBUTING.md) to report a bug or submit a change. To report a vulnerability
privately, follow [SECURITY.md](SECURITY.md).

## License

Copyright 2026 Arkor and Contributors. Choose either the [MIT License](LICENSE-MIT) or the
[Apache License, Version 2.0](LICENSE-APACHE). See [NOTICE](NOTICE).
