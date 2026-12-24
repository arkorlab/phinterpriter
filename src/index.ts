import type { Env } from './env.ts';

export { Bot } from './bot.ts';

export default {
  /** Answers alone, without the bot: a check of a new deployment must not connect it to Discord. */
  fetch(): Response {
    return new Response('discord-translator\n');
  },

  /**
   * Every minute, in production alone. The OIDC token is asked for here because Arkor gives the
   * binding that issues it to the Worker and not to its Durable Objects.
   */
  async scheduled(_controller, env): Promise<void> {
    const issued = await env.ARKOR_OIDC?.token();
    if (issued?.ok !== true) {
      const reason = issued?.reason ?? 'OIDC federation is off for this project';
      console.error(JSON.stringify({ message: 'no OIDC token from Arkor', reason }));
    }
    await env.BOT.getByName('main').wake(issued?.ok === true ? issued.token : undefined);
  },
} satisfies ExportedHandler<Env>;
