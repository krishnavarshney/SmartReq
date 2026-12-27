import { defaultFilter } from 'cmdk';

/**
 * How well a command fits what was typed, 0 to 1. The title is matched loosely ("gtb" finds
 * "Go to Bulk"), but hidden keywords only by the start of their words: loose matching over a long
 * keyword list finds almost any letters somewhere, and would put the wrong command first.
 */
export const paletteScore = (title: string, keywords: string, search: string): number => {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const titleWords = title.toLowerCase().split(/[\s/…]+/);
  const keyWords = keywords.toLowerCase().split(/[\s/]+/);
  if (words.every((w) => titleWords.some((t) => t.startsWith(w)))) return 0.9 + 0.1 * defaultFilter(title, search);
  if (title.toLowerCase().includes(search.trim().toLowerCase())) return 0.8;
  if (words.every((w) => [...titleWords, ...keyWords].some((k) => k.startsWith(w)))) return 0.6;
  // Part of a path, such as "users/1" in a request's URL.
  if (words.every((w) => `${title} ${keywords}`.toLowerCase().includes(w))) return 0.4;
  return 0.3 * defaultFilter(title, search);
};
