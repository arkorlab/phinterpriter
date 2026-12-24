import { afterEach, describe, expect, it, vi } from 'vitest';

import { GoogleAuth, type GoogleCredentials } from '../src/google-auth.ts';

function setup(answers: Response[]) {
  const bodies: URLSearchParams[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: { body: URLSearchParams }) => {
    bodies.push(init.body);
    return answers.shift() ?? Response.error();
  });
  const clock = { now: 1_800_000_000_000 };
  let stored: GoogleCredentials = {};
  const store = {
    read: () => stored,
    write: (next: GoogleCredentials) => {
      stored = next;
    },
  };
  const create = () => new GoogleAuth('//iam.googleapis.com/provider', store, () => clock.now);
  return { create, bodies, clock };
}

const issued = (token: string) => Response.json({ access_token: token, expires_in: 3600 });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GoogleAuth', () => {
  it('exchanges the OIDC token once, and again only when the access token nears its end', async () => {
    const { create, bodies, clock } = setup([issued('a'), issued('b')]);
    const auth = create();
    auth.renew('oidc-1');

    await expect(Promise.all([auth.accessToken(), auth.accessToken()])).resolves.toStrictEqual([
      'a',
      'a',
    ]);
    // A restart goes on with the same token.
    await expect(create().accessToken()).resolves.toBe('a');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.get('subject_token')).toBe('oidc-1');
    expect(bodies[0]?.get('audience')).toBe('//iam.googleapis.com/provider');

    auth.renew('oidc-2');
    clock.now += 56 * 60_000;

    await expect(auth.accessToken()).resolves.toBe('b');
    expect(bodies[1]?.get('subject_token')).toBe('oidc-2');
  });

  it('says why Google refused, without the token', async () => {
    const { create } = setup([
      Response.json({ error_description: 'condition rejected' }, { status: 403 }),
    ]);
    const auth = create();

    await expect(auth.accessToken()).rejects.toThrow('not issued');

    auth.renew('secret-token');

    await expect(auth.accessToken()).rejects.toThrow(/^(?!.*secret-token).*condition rejected/u);
  });
});
