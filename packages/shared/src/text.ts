// Shared helpers for message text.
// Mentions are stored as <@123>, channel links as <#45>.
export const MENTION_RE = /<@(\d+)>/g;
export const CHANNEL_RE = /<#(\d+)>/g;
export const SPECIAL_MENTIONS = ['here', 'channel', 'everyone'] as const;

export function extractMentions(body: string): number[] {
  const ids = new Set<number>();
  for (const m of body.matchAll(MENTION_RE)) ids.add(Number(m[1]));
  return [...ids];
}

export function hasBroadcast(body: string): boolean {
  return /<!(here|channel|everyone)>/.test(body);
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function channelName(s: string): string {
  return s
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_\-]/g, '')
    .replace(/-+/g, '-')
    .slice(0, 64);
}

export const URL_RE = /\bhttps?:\/\/[^\s<>()]+[^\s<>().,;:!?'"\]]/g;
