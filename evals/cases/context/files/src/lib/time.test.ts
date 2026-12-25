import { expect, test } from 'vitest';
import { toHarbourMinutes } from './time';
test('wraps past midnight', () => expect(toHarbourMinutes(new Date('2026-01-01T02:00:00Z'), -240)).toBe(1320));
