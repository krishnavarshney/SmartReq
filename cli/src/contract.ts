import { readFile } from 'node:fs/promises';
import { checkContract, contractTestResult } from '../../src/utils/contract';
import { loadOpenApiDocument } from '../../src/utils/openapi';
import type { Workspace } from '../../src/types';
import { UsageError } from './errors';
import type { ContractCheck } from './run';

/** Load `--contract`: a local OpenAPI / Swagger file (JSON or YAML) or an http(s) URL. */
export const loadContract = async (source: string): Promise<Record<string, unknown>> => {
  let input = source;
  if (!/^https?:\/\//i.test(source)) {
    try {
      input = await readFile(source, 'utf8');
    } catch {
      throw new UsageError(`Can't read the contract ${source}.`);
    }
  }
  try {
    return (await loadOpenApiDocument(input)).spec;
  } catch (e) {
    throw new UsageError(`${source} isn't a usable OpenAPI document: ${(e as Error).message}`);
  }
};

/**
 * Specs to check against, in order: --contract, the request's own collection spec
 * (collections/<slug>/openapi.json), then other collections' specs. The first spec
 * that describes the request decides; requests no spec describes aren't checked.
 */
export const makeContractCheck = (ws: Workspace, explicit?: Record<string, unknown>): ContractCheck | undefined => {
  const byCollection = new Map(ws.collections.flatMap((c) => (c.openapi ? [[c.id, c.openapi.spec] as const] : [])));
  if (!explicit && !byCollection.size) return undefined;
  return (method, url, response, collectionId) => {
    const own = collectionId ? byCollection.get(collectionId) : undefined;
    const specs = [explicit, own, ...[...byCollection.values()].filter((s) => s !== own)].filter((s): s is Record<string, unknown> => !!s);
    for (const spec of specs) {
      const result = contractTestResult(checkContract(spec, method, url, response));
      if (result) return result;
    }
    return null;
  };
};
