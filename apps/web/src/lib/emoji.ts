// Emoji data loads lazily (it's ~400 KB) the first time a picker or autocomplete needs it.
export interface EmojiEntry { emoji: string; name: string; slug: string; group: string; tone: boolean }
export interface EmojiGroup { name: string; slug: string; emojis: EmojiEntry[] }

// Friendly shortcodes people already type, mapped to the dataset's slugs.
export const ALIASES: Record<string, string> = {
  '+1': '👍', thumbsup: '👍', '-1': '👎', thumbsdown: '👎', smile: '😄', smiley: '😃', grin: '😁', joy: '😂', rofl: '🤣', laughing: '😆',
  wink: '😉', blush: '😊', heart_eyes: '😍', kissing_heart: '😘', thinking: '🤔', thinking_face: '🤔', eyes: '👀', fire: '🔥', tada: '🎉',
  heart: '❤️', rocket: '🚀', '100': '💯', pray: '🙏', clap: '👏', wave: '👋', ok_hand: '👌', raised_hands: '🙌', muscle: '💪',
  white_check_mark: '✅', check: '✅', heavy_check_mark: '✔️', x: '❌', warning: '⚠️', bulb: '💡', sparkles: '✨', star: '⭐', zap: '⚡',
  sob: '😭', cry: '😢', sweat_smile: '😅', upside_down: '🙃', slightly_smiling_face: '🙂', neutral_face: '😐', expressionless: '😑',
  rage: '😡', angry: '😠', scream: '😱', sunglasses: '😎', nerd: '🤓', party: '🥳', partying_face: '🥳', skull: '💀', ghost: '👻',
  poop: '💩', hankey: '💩', see_no_evil: '🙈', facepalm: '🤦', shrug: '🤷', point_up: '☝️', point_right: '👉', point_left: '👈',
  coffee: '☕', beer: '🍺', beers: '🍻', pizza: '🍕', cake: '🍰', bug: '🐛', lock: '🔒', key: '🔑', memo: '📝', pushpin: '📌',
  calendar: '📅', chart: '📈', moneybag: '💰', gift: '🎁', trophy: '🏆', medal: '🏅', hourglass: '⏳', alarm_clock: '⏰', bell: '🔔',
  speech_balloon: '💬', question: '❓', exclamation: '❗', red_circle: '🔴', green_circle: '🟢', yellow_circle: '🟡', large_blue_circle: '🔵',
  ship: '🚢', construction: '🚧', hammer: '🔨', wrench: '🔧', gear: '⚙️', package: '📦', link: '🔗', mag: '🔍', tools: '🛠️',
  sunny: '☀️', rainbow: '🌈', snowflake: '❄️', umbrella: '☂️', cloud: '☁️', seedling: '🌱', evergreen_tree: '🌲', dog: '🐶', cat: '🐱',
  hugs: '🤗', hugging_face: '🤗', relieved: '😌', sleeping: '😴', zany: '🤪', mind_blown: '🤯', exploding_head: '🤯', saluting_face: '🫡',
  melting_face: '🫠', handshake: '🤝', crossed_fingers: '🤞', v: '✌️', metal: '🤘', call_me: '🤙', writing_hand: '✍️', brain: '🧠',
};

let data: EmojiGroup[] | null = null;
let bySlug: Map<string, string> | null = null;
let loading: Promise<EmojiGroup[]> | null = null;

export function loadEmoji(): Promise<EmojiGroup[]> {
  if (data) return Promise.resolve(data);
  if (!loading) {
    loading = import('unicode-emoji-json/data-by-group.json').then((mod: any) => {
      const raw = (mod.default ?? mod) as any[];
      data = raw
        .filter((g) => g.slug !== 'component')
        .map((g) => ({ name: g.name, slug: g.slug, emojis: g.emojis.map((e: any) => ({ emoji: e.emoji, name: e.name, slug: e.slug, group: g.name, tone: e.skin_tone_support })) }));
      bySlug = new Map();
      for (const g of data) for (const e of g.emojis) bySlug.set(e.slug, e.emoji);
      return data;
    });
  }
  return loading;
}

export function shortcodeToEmoji(code: string): string | undefined {
  return ALIASES[code] ?? bySlug?.get(code);
}

export function searchEmoji(q: string, limit = 40): EmojiEntry[] {
  if (!data) return [];
  const s = q.toLowerCase().replace(/^:/, '');
  const out: EmojiEntry[] = [];
  const seen = new Set<string>();
  for (const [alias, emoji] of Object.entries(ALIASES)) {
    if (alias.startsWith(s) && !seen.has(emoji)) { seen.add(emoji); out.push({ emoji, name: alias.replace(/_/g, ' '), slug: alias, group: '', tone: false }); }
  }
  for (const g of data) for (const e of g.emojis) {
    if (out.length >= limit) return out;
    if (seen.has(e.emoji)) continue;
    if (e.slug.startsWith(s) || e.name.includes(s)) { seen.add(e.emoji); out.push(e); }
  }
  return out.slice(0, limit);
}

/** True when the text is only emoji (for big "jumbo" rendering). */
export function isEmojiOnly(text: string) {
  const t = text.trim();
  if (!t || t.length > 40) return false;
  const stripped = t.replace(/:[a-z0-9_+-]+:/g, '').replace(/\s+/g, '');
  return /^(\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f)*$/u.test(stripped) && (stripped.length > 0 || /:[a-z0-9_+-]+:/.test(t));
}

const TONES = ['', '\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];
/** Apply a skin tone (0 = default yellow) to an emoji that supports one. */
export function withTone(emoji: string, tone: number): string {
  if (!tone || !TONES[tone]) return emoji;
  const [first, ...rest] = Array.from(emoji.replace(/\uFE0F/g, ''));
  return first + TONES[tone] + rest.join('');
}
