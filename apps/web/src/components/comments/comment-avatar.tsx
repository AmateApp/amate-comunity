import { Bot } from 'lucide-react';
import type { CommentEntry } from '@/lib/comment-types';
import { Avatar, AvatarFallback, AvatarImage } from '../ui/avatar';

export function CommentAvatar({ author }: { author: CommentEntry['author'] }) {
  const agent = author.kind === 'agent';
  const brand = agent && !author.image ? author.name.trim().toLowerCase() : '';
  const logo = ['claude', 'codex', 'muse'].includes(brand) ? brand : undefined;
  const words = author.name.trim().split(/\s+/);
  const initials = (words[0].charAt(0) + (words.length > 1 ? words.at(-1)!.charAt(0) : '')).toUpperCase();
  return <Avatar className={agent ? 'comment-avatar comment-avatar-agent' : 'comment-avatar'} aria-hidden="true">
    {logo && <AvatarImage src={`/agents/${logo}.svg`} data-logo={logo} alt="" />}
    {author.image && <AvatarImage src={author.image} referrerPolicy="no-referrer" alt="" />}
    <AvatarFallback className="bg-transparent text-[11px]">{agent ? <Bot size={17} /> : initials}</AvatarFallback>
  </Avatar>;
}
