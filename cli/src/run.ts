/** The shared runner, plus reading data rows from files. */
import { readFile } from 'node:fs/promises';
import Papa from 'papaparse';
import { UsageError } from './errors';

export * from '../../src/engine/run';

/** Read data rows from a CSV (header row required) or a JSON array of objects. */
export const loadRows = async (path: string): Promise<Record<string, string>[]> => {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new UsageError(`Can't read the data file ${path}.`);
  }
  const asString = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));
  if (/\.json$/i.test(path) || /^\s*\[/.test(text)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw new UsageError(`${path} is not valid JSON: ${(e as Error).message}`);
    }
    if (!Array.isArray(parsed) || parsed.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) {
      throw new UsageError(`${path} must be a JSON array of objects, one per row.`);
    }
    return parsed.map((r) => Object.fromEntries(Object.entries(r as object).map(([k, v]) => [k, asString(v)])));
  }
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^﻿/, ''), { header: true, skipEmptyLines: 'greedy' });
  if (parsed.errors.length && !parsed.data.length) throw new UsageError(`${path} could not be read as CSV: ${parsed.errors[0].message}`);
  return parsed.data.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim(), asString(v)])));
};
