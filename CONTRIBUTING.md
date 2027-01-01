# Contributing to Phinterpriter

## Report a problem

[Open an issue](https://github.com/arkorlab/phinterpriter/issues/new) with the commit you ran, what
you expected and what happened. For a missing or duplicate translation, include the order of events.
For example, did you edit the message while the bot was reconnecting?

Use made-up messages and IDs. Leave out tokens, private conversations and deployment settings.
Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Run the bot locally in tests

Use Node.js 24.10 or later and pnpm 12.15.0. From the repository root, run

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
```

`pnpm check` checks types, lint and formatting. Use `pnpm format` to apply formatting.

The [integration suite](test/bot.test.ts) builds the Worker and runs it in workerd. A
[local test Worker](test/world.mjs) stands in for Discord, Google and Arkor. You can exercise a
message edit or a reconnect without a Discord server, a cloud account or a paid Gemini call.

To run just the integration suite, use `pnpm test test/bot.test.ts`. For a change to how links
or code blocks are handled, start with `pnpm test test/text.test.ts`.

## Submit a change

- Check the [invariants](AGENTS.md#invariants) before changing how the bot handles messages,
  connections or spending.
- Add a regression test for a bug fix. Use synthetic messages in fixtures.
- Update [the English README](README.md) and [the Japanese README](README.ja.md) together when
  setup or user-visible behaviour changes.
- Run `pnpm check` and `pnpm test`. In the pull request, describe the change and how you tested it.

## License

By submitting a pull request, you agree to license your contribution under both the
[MIT License](LICENSE-MIT) and the [Apache License, Version 2.0](LICENSE-APACHE).
Recipients can choose either license. See [NOTICE](NOTICE).
