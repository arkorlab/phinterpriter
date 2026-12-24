# discord-translator

`pnpm check` and `pnpm test` must pass. `test/bot.test.ts` runs the built bot in workerd against
`test/world.mjs`, which stands in for Discord, Google and Arkor.

This repository is meant for anyone to deploy. Keep names, IDs and amounts of a particular
deployment out of the code, commit messages and pull requests: they are settings.

## Invariants

- **Only `scheduled()` wakes the Durable Object, never `fetch()`.** Arkor requests a copy of each new
  deployment before publishing it, and that copy must not open a second Discord session.
- **At most one IDENTIFY in 90 seconds**, across restarts. Discord resets the token of a bot that
  identifies more than 1,000 times in a day.
- **The budget errs high.** A call is paid for before it is made, and one whose cost is unknown
  counts in full. A budget that cannot be read stops the bot.
- **Message text is never stored or logged**, nor is any token.
- **A translation mentions nobody** (`allowed_mentions`), whatever the model wrote.
- Handling an event twice must be harmless: a resumed session repeats events.

## Review guidelines

Look first for a broken invariant above, a message lost or translated twice across a reconnect or a
restart, an error that stops the bot for good, and spending that escapes the budget.
