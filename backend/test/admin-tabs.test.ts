import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { adminPage } from '../src/routes/admin-page.js';

// Just enough of the DOM to run the panel's script.
type Node = { textContent: string; kids: (Node | string)[]; [k: string]: unknown };
const node = (): Node => {
  const n: Node = {
    textContent: '',
    kids: [],
    dataset: {},
    classList: { toggle() {} },
    listeners: {},
    addEventListener(type: string, fn: unknown) {
      (n.listeners as Record<string, unknown>)[type] = fn;
    },
    append: (...k: Node[]) => void n.kids.push(...k),
    replaceChildren: (...k: Node[]) => void (n.kids = k),
  };
  return n;
};
const text = (n: Node | string): string => (typeof n === 'string' ? n : [n.textContent, ...n.kids.map(text)].join(' '));

const user = (username: string, status: string, reactivationRequestedAt: string | null = null) => ({
  id: username,
  username,
  email: `${username}@example.test`,
  status,
  isAdmin: false,
  backstory: '',
  backstoryStatus: 'none',
  images: [],
  reactivationRequestedAt,
});

describe('admin panel tabs', () => {
  it('keeps deactivated accounts out of the players list and count, in their own tab', async () => {
    const script = adminPage('Test', 'n', 'Admin').match(/<script nonce="n">([\s\S]*)<\/script>/)![1]!;
    const ids: Record<string, Node> = {};
    const $ = (s: string) => (ids[s] ??= node());
    const all = [user('Alive', 'active'), user('Gone', 'deactivated'), user('Back', 'deactivated', '2026-01-01T00:00:00Z'), user('Bad', 'banned')];
    runInNewContext(script, {
      document: { querySelector: $, querySelectorAll: () => [], createElement: node },
      fetch: async () => ({ ok: true, status: 200, json: async () => all }),
      location: { replace() {} },
      setInterval() {},
    });
    const open = async (tab: string) => {
      const click = ($('#tabs').listeners as { click: (e: unknown) => void }).click;
      click({ target: { closest: () => ({ dataset: { t: tab } }) } });
      await new Promise((r) => setTimeout(r));
      return text($('#view'));
    };

    const players = await open('users');
    expect(players).toContain('Активные игроки (1)');
    expect(players).toContain('Alive');
    expect(players).toContain('Bad');
    expect(players).not.toContain('Gone');
    expect($('#n-users').textContent).toBe(' (1)');
    expect($('#n-off').textContent).toBe(' (2)');

    const off = await open('off');
    expect(off).toContain('Деактивированные (2)');
    expect(off).toContain('Активировать');
    expect(off).not.toContain('Alive');
    expect(off.indexOf('Back')).toBeLessThan(off.indexOf('Gone'));

    // A request to come back stays on the first tab, where the red badge points.
    expect(await open('pending')).toContain('Просят активацию (1)');
  });
});
