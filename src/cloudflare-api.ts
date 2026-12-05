// A minimal, read-only Cloudflare API client for preflight. Each call names the token permission it needs, so a
// refusal says what to add. The token is sent only in the Authorization header and never printed.
const API = 'https://api.cloudflare.com/client/v4';

interface Envelope<T> {
  success: boolean;
  errors?: { code: number; message: string }[];
  result: T;
  result_info?: { page: number; per_page: number; total_pages?: number; count: number; total_count?: number };
}

export class CloudflareApiError extends Error {
  readonly status: number;
  readonly codes: number[];
  constructor(message: string, status: number, codes: number[]) {
    super(message);
    this.name = 'CloudflareApiError';
    this.status = status;
    this.codes = codes;
  }
}

export type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<Response>;

export class CloudflareApi {
  readonly #token: string;
  readonly #fetch: Fetch;
  constructor(token: string, fetchImpl: Fetch = fetch) {
    this.#token = token;
    this.#fetch = fetchImpl;
  }

  async get<T>(path: string, permission: string): Promise<{ result: T; info: Envelope<T>['result_info'] }> {
    const response = await this.#fetch(`${API}${path}`, { headers: { authorization: `Bearer ${this.#token}`, accept: 'application/json' } });
    let body: Envelope<T> | undefined;
    try {
      body = (await response.json()) as Envelope<T>;
    } catch {
      body = undefined;
    }
    if (!response.ok || !body?.success) {
      const codes = body?.errors?.map((e) => e.code) ?? [];
      const detail = body?.errors?.map((e) => `${e.code}: ${e.message}`).join('; ') || response.statusText;
      const hint = response.status === 401 || response.status === 403 ? ` The API token is invalid, expired, or lacks "${permission}".` : '';
      throw new CloudflareApiError(`GET ${path.split('?')[0]} failed (${response.status}: ${detail}).${hint}`, response.status, codes);
    }
    return { result: body.result, info: body.result_info };
  }

  /** Every page of a paginated list. */
  async list<T>(path: string, permission: string, perPage = 100): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; ; page++) {
      const sep = path.includes('?') ? '&' : '?';
      const { result, info } = await this.get<T[]>(`${path}${sep}page=${page}&per_page=${perPage}`, permission);
      out.push(...result);
      if (!info || result.length < perPage || (info.total_pages !== undefined && page >= info.total_pages)) return out;
    }
  }
}
