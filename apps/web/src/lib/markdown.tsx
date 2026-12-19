// A small, safe message formatter: builds React elements, never raw HTML.
import { Fragment, type ReactNode } from 'react';
import type { Channel, CustomEmoji, User } from '@hearth/shared';
import { shortcodeToEmoji } from './emoji';

export interface RenderCtx {
  users: Record<number, User>;
  channels: Record<number, Channel>;
  emoji: CustomEmoji[];
  meId: number;
  onMention?: (userId: number) => void;
  onChannel?: (channelId: number) => void;
}

let key = 0;
const k = () => key++;

function safeHref(url: string) {
  return /^(https?:|mailto:)/i.test(url) ? url : undefined;
}

// Inline tokens, in priority order.
const INLINE = /(`[^`\n]+`)|(<@\d+>)|(<#\d+>)|(<!(?:here|channel|everyone)>)|(\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^)\s]+\))|(\bhttps?:\/\/[^\s<>()]+[^\s<>().,;:!?'"\]])|(\*\*[^*\n]+?\*\*)|(\*[^*\s][^*\n]*?\*)|(\b_[^_\n]+?_\b)|(~~[^~\n]+?~~)|(:[a-z0-9_+-]+:)/g;

function inline(text: string, ctx: RenderCtx): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const i = m.index!;
    if (i > last) out.push(text.slice(last, i));
    const [tok] = m;
    if (m[1]) out.push(<code key={k()} className="md-code">{tok.slice(1, -1)}</code>);
    else if (m[2]) {
      const id = Number(tok.slice(2, -1));
      const u = ctx.users[id];
      out.push(<button key={k()} type="button" className={`mention${id === ctx.meId ? ' mention-me' : ''}`} onClick={() => ctx.onMention?.(id)}>@{u ? u.displayName : 'unknown'}</button>);
    } else if (m[3]) {
      const id = Number(tok.slice(2, -1));
      const c = ctx.channels[id];
      out.push(<button key={k()} type="button" className="mention channel-ref" onClick={() => ctx.onChannel?.(id)}>#{c?.name ?? 'private-channel'}</button>);
    } else if (m[4]) out.push(<span key={k()} className="mention mention-me">@{tok.slice(2, -1)}</span>);
    else if (m[5]) {
      const label = tok.slice(1, tok.indexOf(']('));
      const href = safeHref(tok.slice(tok.indexOf('](') + 2, -1));
      out.push(href ? <a key={k()} href={href} target="_blank" rel="noreferrer noopener">{label}</a> : label);
    } else if (m[6]) {
      const href = safeHref(tok);
      out.push(<a key={k()} href={href} target="_blank" rel="noreferrer noopener">{tok.replace(/^https?:\/\/(www\.)?/, '').slice(0, 80)}{tok.length > 90 ? '…' : ''}</a>);
    } else if (m[7]) out.push(<strong key={k()}>{inline(tok.slice(2, -2), ctx)}</strong>);
    else if (m[8]) out.push(<em key={k()}>{inline(tok.slice(1, -1), ctx)}</em>);
    else if (m[9]) out.push(<em key={k()}>{inline(tok.slice(1, -1), ctx)}</em>);
    else if (m[10]) out.push(<s key={k()}>{inline(tok.slice(2, -2), ctx)}</s>);
    else if (m[11]) {
      const name = tok.slice(1, -1);
      const custom = ctx.emoji.find((e) => e.name === name);
      if (custom) out.push(<img key={k()} className="emoji-custom" src={custom.url} alt={tok} title={tok} draggable={false} />);
      else {
        const uni = shortcodeToEmoji(name);
        out.push(uni ? <span key={k()} className="emoji" title={tok}>{uni}</span> : tok);
      }
    }
    last = i + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function withBreaks(lines: string[], ctx: RenderCtx): ReactNode[] {
  return lines.flatMap((l, i) => (i ? [<br key={k()} />, ...inline(l, ctx)] : inline(l, ctx)));
}

export function renderMarkdown(body: string, ctx: RenderCtx): ReactNode {
  const blocks: ReactNode[] = [];
  const parts = body.split(/(```[\s\S]*?(?:```|$))/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('```')) {
      let code = part.replace(/^```/, '').replace(/```$/, '');
      const lang = code.match(/^([\w+-]{1,20})\n/)?.[1];
      if (lang) code = code.slice(lang.length + 1);
      blocks.push(<pre key={k()} className="md-pre" data-lang={lang}><code>{code.replace(/^\n|\n$/g, '')}</code></pre>);
      continue;
    }
    // Group consecutive quote / list lines.
    const lines = part.split('\n');
    let buf: string[] = [];
    let mode: 'p' | 'quote' | 'ul' | 'ol' = 'p';
    const flush = () => {
      if (!buf.length) return;
      if (mode === 'quote') blocks.push(<blockquote key={k()} className="md-quote">{withBreaks(buf, ctx)}</blockquote>);
      else if (mode === 'ul') blocks.push(<ul key={k()} className="md-list">{buf.map((l) => <li key={k()}>{inline(l, ctx)}</li>)}</ul>);
      else if (mode === 'ol') blocks.push(<ol key={k()} className="md-list">{buf.map((l) => <li key={k()}>{inline(l, ctx)}</li>)}</ol>);
      else {
        // Trim blank lines at edges of a paragraph group but keep inner ones.
        while (buf.length && !buf[0].trim()) buf.shift();
        while (buf.length && !buf[buf.length - 1].trim()) buf.pop();
        if (buf.length) blocks.push(<p key={k()} className="md-p">{withBreaks(buf, ctx)}</p>);
      }
      buf = [];
    };
    for (const line of lines) {
      const q = line.match(/^>\s?(.*)$/);
      const ul = line.match(/^\s*[-*•]\s+(.*)$/);
      const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
      const next = q ? 'quote' : ul ? 'ul' : ol ? 'ol' : 'p';
      if (next !== mode) { flush(); mode = next; }
      buf.push(q ? q[1] : ul ? ul[1] : ol ? ol[1] : line);
    }
    flush();
  }
  return <Fragment>{blocks}</Fragment>;
}

/** Render a search snippet with \u0002…\u0003 highlight markers. */
export function renderSnippet(s: string, ctx: RenderCtx): ReactNode {
  return s.split(/(\u0002[^\u0003]*\u0003)/).map((part) =>
    part.startsWith('\u0002') ? <mark key={k()}>{part.slice(1, -1)}</mark> : <Fragment key={k()}>{inline(part, ctx)}</Fragment>);
}
