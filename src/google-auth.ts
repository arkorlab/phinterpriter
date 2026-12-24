const TOKEN_URL = 'https://sts.googleapis.com/v1/token';
const REFRESH_BEFORE_MS = 5 * 60_000;

export interface AccessToken {
  readonly token: string;
  readonly expiresAt: number;
}

export interface GoogleCredentials {
  /** The deployment's latest OIDC token from Arkor. */
  readonly subject?: string | undefined;
  readonly access?: AccessToken | undefined;
}

/** Where the credentials are kept, so a restart can go on without waiting for the next ones. */
export interface CredentialStore {
  read(): GoogleCredentials;
  write(credentials: GoogleCredentials): void;
}

/**
 * Google access tokens for the bot, without a stored key: Google exchanges the deployment's
 * short-lived OIDC token for one, trusting the workload identity provider set up for it.
 */
export class GoogleAuth {
  readonly #provider: string;
  readonly #store: CredentialStore;
  readonly #now: () => number;
  #exchange: Promise<string> | undefined;

  constructor(provider: string, store: CredentialStore, now: () => number = Date.now) {
    this.#provider = provider;
    this.#store = store;
    this.#now = now;
  }

  /** Takes a newer OIDC token, for the exchanges from now on. */
  renew(subject: string): void {
    const credentials = this.#store.read();
    if (credentials.subject !== subject) this.#store.write({ ...credentials, subject });
  }

  async accessToken(): Promise<string> {
    const { access } = this.#store.read();
    if (access !== undefined && access.expiresAt - this.#now() > REFRESH_BEFORE_MS) {
      return access.token;
    }
    this.#exchange ??= this.#exchangeToken().finally(() => {
      this.#exchange = undefined;
    });
    return this.#exchange;
  }

  async #exchangeToken(): Promise<string> {
    const { subject } = this.#store.read();
    if (subject === undefined) throw new Error('Arkor has not issued an OIDC token yet');
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        audience: this.#provider,
        scope: 'https://www.googleapis.com/auth/cloud-platform',
        requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
        subject_token: subject,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      // Google says which check failed (audience, condition, expiry); it does not echo the token.
      const { error_description: reason } = await response
        .json<{ error_description?: string }>()
        .catch(() => ({ error_description: undefined }));
      throw new Error(
        `Google refused the token exchange (${String(response.status)}): ${reason ?? 'no reason given'}`,
      );
    }
    const answer = await response.json<{ access_token: string; expires_in?: number }>();
    const access = {
      token: answer.access_token,
      expiresAt: this.#now() + (answer.expires_in ?? 3600) * 1000,
    };
    this.#store.write({ ...this.#store.read(), access });
    return access.token;
  }
}
