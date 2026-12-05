import { createHash } from 'node:crypto';
import type { Framework } from './schema.js';

const MAX_MESSAGE_LENGTH = 4096;
export const MAX_SUITE_LENGTH = 1024;
export const MAX_NAME_LENGTH = 2048;

export function testIdentity(r: { framework: Framework; suite: string; name: string }): string {
  return createHash('sha256').update(`${r.framework}\0${r.suite}\0${r.name}`).digest('hex');
}

export function truncateMessage(msg: string | undefined): string | undefined {
  return msg === undefined ? undefined : msg.slice(0, MAX_MESSAGE_LENGTH);
}

/**
 * Fits `value` into `max` UTF-16 units. Longer values are cut and suffixed with
 * `…#<first 8 hex of sha256(value)>`, so distinct long values stay distinct and the result is stable.
 */
export function fitField(value: string, max: number): string {
  if (value.length <= max) return value;
  const suffix = `…#${createHash('sha256').update(value).digest('hex').slice(0, 8)}`;
  let cut = max - suffix.length;
  // Don't split a surrogate pair.
  const code = value.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut--;
  return value.slice(0, cut) + suffix;
}
