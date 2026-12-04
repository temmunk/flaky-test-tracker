import { createHash } from 'node:crypto';
import type { Framework } from './schema.js';

const MAX_MESSAGE_LENGTH = 4096;

export function testIdentity(r: { framework: Framework; suite: string; name: string }): string {
  return createHash('sha256').update(`${r.framework}\0${r.suite}\0${r.name}`).digest('hex');
}

export function truncateMessage(msg: string | undefined): string | undefined {
  return msg === undefined ? undefined : msg.slice(0, MAX_MESSAGE_LENGTH);
}
