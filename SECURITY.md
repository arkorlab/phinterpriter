# Security policy

Please report vulnerabilities privately to [security@arkor.ai](mailto:security@arkor.ai).
Keep the details out of public issues and pull requests.

Include the commit you deployed, the impact and steps to reproduce the problem with synthetic
data. For example, if a translation appeared in an unexpected channel, describe the channel
permissions and where the original and reply appeared.

Remove tokens, message text, server and channel IDs, and cloud account details from examples and
logs. If a Discord bot token was exposed, reset it in the
[Discord Developer Portal](https://discord.com/developers/applications), update the
`DISCORD_BOT_TOKEN` secret in Arkor and redeploy.
