import { describe, expect, it } from 'vitest';
import { paletteScore } from './paletteFilter';

const items: [string, string][] = [
  ['New request', 'Actions'],
  ['Add to CI…', 'github actions gitlab pipeline workflow monitor'],
  ['Describe a flow', 'ai generate scenario steps'],
  ['Import collection…', 'openapi swagger postman insomnia bruno har curl'],
  ['Go to Bulk', 'Navigate'],
  ['Go to Flow', 'Navigate'],
  ['Get user', 'Shop / Users GET https://api.example.com/users/1'],
];
const best = (search: string) =>
  items
    .map(([title, keywords]) => ({ title, score: paletteScore(title, keywords, search) }))
    .filter((i) => i.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((i) => i.title);

describe('paletteScore', () => {
  it('puts a title match before anything hidden', () => {
    expect(best('bulk')[0]).toBe('Go to Bulk');
    expect(best('new')[0]).toBe('New request');
  });
  it("doesn't match letters scattered over keywords", () => {
    expect(best('bulk')).not.toContain('Add to CI…');
  });
  it('still finds commands by keyword, URL and loose title', () => {
    expect(best('gitlab')).toEqual(['Add to CI…']);
    expect(best('curl')[0]).toBe('Import collection…');
    expect(best('users/1')[0]).toBe('Get user');
    expect(best('gtb')[0]).toBe('Go to Bulk');
    expect(best('get shop')[0]).toBe('Get user');
  });
});
