import { one } from '../db.ts';
import { decrypt } from '../auth.ts';
import { HttpError } from '../errors.ts';

export class GitHub {
  token: string;
  constructor(token: string) { this.token = token; }

  async req<T = any>(path: string, init: RequestInit & { etag?: string } = {}): Promise<{ data: T; status: number; etag: string | null }> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'Hearth-Chat',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    };
    if (init.etag) headers['if-none-match'] = init.etag;
    const res = await fetch(path.startsWith('http') ? path : `https://api.github.com${path}`, { ...init, headers, signal: AbortSignal.timeout(15000) });
    if (res.status === 304) return { data: null as T, status: 304, etag: init.etag ?? null };
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const msg = data?.message ?? res.statusText;
      throw new HttpError(res.status === 401 ? 400 : res.status === 404 ? 404 : 502, `GitHub: ${msg}`);
    }
    return { data, status: res.status, etag: res.headers.get('etag') };
  }

  get<T = any>(path: string) { return this.req<T>(path).then((r) => r.data); }
}

export function githubFor(orgId: number): GitHub | null {
  const row = one<{ token_enc: string }>('SELECT token_enc FROM github_connections WHERE org_id = ?', orgId);
  if (!row) return null;
  try { return new GitHub(decrypt(row.token_enc)); } catch { return null; }
}
