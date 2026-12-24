// Everything the bot talks to, as one Worker: Discord's gateway and REST API, Google's token
// exchange and Gemini, and Arkor's OIDC binding. The tests steer it through `http://world/…`.
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';

export class Oidc extends WorkerEntrypoint {
  token() {
    return { ok: true, token: 'arkor-oidc' };
  }
}

export class World extends DurableObject {
  socket;
  calls = [];
  received = [];
  nextReply = 1;
  geminiStatus = 200;
  /** How many more replies Discord takes. */
  repliesLeft = Infinity;

  async fetch(request) {
    const url = new URL(request.url);
    switch (url.hostname) {
      case 'world': {
        return this.steer(url.pathname, request);
      }
      case 'gateway.discord.gg':
      case 'resume.discord.gg': {
        return this.gateway();
      }
      case 'discord.com': {
        return this.rest(url, request);
      }
      case 'sts.googleapis.com': {
        const form = new URLSearchParams(await request.text());
        return form.get('subject_token') === 'arkor-oidc'
          ? Response.json({ access_token: 'google-access', expires_in: 3600 })
          : Response.json({ error_description: 'wrong token' }, { status: 401 });
      }
      case 'aiplatform.googleapis.com': {
        return this.gemini(request);
      }
      default: {
        return new Response(`unexpected host ${url.hostname}`, { status: 500 });
      }
    }
  }

  async steer(path, request) {
    if (path === '/emit') this.socket.send(await request.text());
    if (path === '/drop') this.socket.close(4000, 'test');
    if (path === '/replies') this.repliesLeft = Number(await request.text());
    if (path === '/gemini') this.geminiStatus = Number(await request.text());
    return Response.json({ calls: this.calls, received: this.received });
  }

  gateway() {
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    server.addEventListener('message', ({ data }) => {
      const payload = JSON.parse(data);
      this.received.push(payload);
      if (payload.op === 2) {
        const d = { session_id: 'session', resume_gateway_url: 'wss://resume.discord.gg' };
        server.send(JSON.stringify({ op: 0, s: 1, t: 'READY', d }));
      }
      if (payload.op === 6) {
        server.send(JSON.stringify({ op: 0, s: payload.d.seq + 1, t: 'RESUMED', d: {} }));
      }
      if (payload.op === 1) server.send(JSON.stringify({ op: 11 }));
    });
    this.socket = server;
    server.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 45_000 } }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async rest(url, request) {
    const body = request.method === 'DELETE' ? undefined : await request.json();
    const authorized = request.headers.get('authorization') === 'Bot discord-token';
    if (!authorized) return Response.json({ code: 0 }, { status: 401 });
    if (request.method === 'POST' && this.repliesLeft-- <= 0) {
      return Response.json({ code: 50013 }, { status: 403 });
    }
    this.calls.push({ method: request.method, path: url.pathname.replace('/api/v10', ''), body });
    if (request.method === 'DELETE') return new Response(null, { status: 204 });
    return Response.json({ id: `reply-${this.nextReply++}` });
  }

  async gemini(request) {
    if (request.headers.get('authorization') !== 'Bearer google-access') {
      return Response.json({ error: { status: 'UNAUTHENTICATED' } }, { status: 401 });
    }
    if (this.geminiStatus !== 200) {
      return Response.json({ error: { status: 'TEST' } }, { status: this.geminiStatus });
    }
    const { contents } = await request.json();
    const { text } = contents[0].parts[0];
    const source = /[ぁ-ん]/u.test(text) ? 'ja' : text.startsWith('Bonjour') ? 'other' : 'en';
    const translation = source === 'other' ? '' : `(${source}) ${text}`;
    return Response.json({
      candidates: [
        {
          content: { parts: [{ text: JSON.stringify({ source, translation }) }] },
          finishReason: 'STOP',
        },
      ],
      usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 20 },
    });
  }
}

export default {
  fetch(request, env) {
    return env.WORLD.getByName('world').fetch(request);
  },
};
