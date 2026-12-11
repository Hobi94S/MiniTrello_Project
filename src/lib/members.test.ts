import { describe, expect, it, vi } from 'vitest';
import { memberInitials, memberLabel } from './members';

vi.mock('./api', () => ({ apiRequest: vi.fn() }));

describe('member display helpers', () => {
  it('prefers the name, then the email', () => {
    expect(memberLabel({ name: ' Ana Souza ', email: 'ana@example.com' })).toBe('Ana Souza');
    expect(memberLabel({ name: null, email: 'ana@example.com' })).toBe('ana@example.com');
    expect(memberLabel({ name: '', email: null })).toBe('Membro do projeto');
  });

  it('builds initials from names and emails', () => {
    expect(memberInitials('Ana Maria Souza')).toBe('AS');
    expect(memberInitials('pedro.santos@example.com')).toBe('PS');
    expect(memberInitials('gui')).toBe('GU');
    expect(memberInitials('')).toBe('?');
  });
});
