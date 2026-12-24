# discord-translator

A Discord bot that lets people who write English and people who write Japanese share a channel. It
replies to every English message with a Japanese translation and to every Japanese message with an
English one. It translates with Gemini on Google Cloud and runs on [Arkor](https://arkor.dev).

- Replies notify nobody, and follow the original when it is edited or deleted.
- Code, links, mentions and custom emoji come through unchanged.
- Messages in other languages, from bots, or without any words get no reply.
- It reads every channel it can see: choose them with Discord's channel permissions.
- A daily budget limits what it can spend on Gemini.

## Set it up

You need a Discord server you manage, a Google Cloud billing account, the
[gcloud CLI](https://cloud.google.com/sdk/docs/install) and an Arkor team.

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
no key to create or keep.

```bash
infra/setup-gcp.sh project    --project my-translator --billing-account 000000-000000-000000
infra/setup-gcp.sh federation --project my-translator --arkor-team team_…
infra/setup-gcp.sh allow      --project my-translator --arkor-project project_…
```

`federation` prints the value of `GCP_WIF_PROVIDER`. To have Google pause Gemini when a month's use
reaches an amount, in your billing account's currency:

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

Tell your members that their messages are sent to Google Cloud to be translated.

## How it works

Discord sends messages only over a WebSocket that stays open, its gateway. A single Durable Object
holds that connection. An alarm every 30 seconds checks it, and a cron job every minute starts the
bot after a deployment and hands it a fresh OIDC token. After a restart it resumes the same session,
so messages sent in the meantime are still translated.

The bot stores the IDs of messages and of their translations for 30 days, with a hash of the text.
It neither stores nor logs the text itself.

The most a Gemini call can cost is taken from the day's budget before the call, and corrected
afterwards. Once the budget is used up, the bot stops translating until midnight in Japan.

One member can have about 60,000 characters translated in an hour, so nobody can use up the budget
for everybody else.

## Development

```bash
pnpm install
pnpm check  # types, lint and formatting
pnpm test   # builds the bot and runs it against a stand-in for Discord and Google
```
