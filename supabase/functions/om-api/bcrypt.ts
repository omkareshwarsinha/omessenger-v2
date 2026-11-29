/**
 * bcrypt adapter.
 *
 * The original PHP backend used password_hash()/password_verify() (bcrypt),
 * so existing account hashes and recovery-phrase hashes keep working.
 *
 * Module resolution:
 *   Deno -> deno.json maps "#bcrypt" to npm:bcryptjs@3.0.3
 *   Node -> root package.json maps "#bcrypt" to the bcryptjs npm package
 */
// @ts-ignore - bare/import-map specifier resolved by Deno or Node package imports
import bcrypt from '#bcrypt';

export const hash = (value: string, rounds = 10): Promise<string> => bcrypt.hash(value, rounds);
export const compare = (value: string, hashed: string): Promise<boolean> => bcrypt.compare(value, hashed || '');
