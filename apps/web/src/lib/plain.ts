import type { Channel, User } from '@hearth/shared';
/** Message text without markup, for notifications and previews. */
export function plainText(body: string, users: Record<number, User>, channels: Record<number, Channel>) {
  return body
    .replace(/<@(\d+)>/g, (_, id) => `@${users[+id]?.displayName ?? 'someone'}`)
    .replace(/<#(\d+)>/g, (_, id) => `#${channels[+id]?.name ?? 'channel'}`)
    .replace(/<!(here|channel|everyone)>/g, '@$1')
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/[*_~`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
