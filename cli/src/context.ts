/** A loaded workspace with an environment chosen: what every command that sends requests starts from. */
import type { Environment, KeyValueItem, Workspace } from '../../src/types';
import { applyScope, scopeOf } from '../../src/utils/collection';
import { isMutatingMethod } from '../../src/utils/protectedEnv';
import { collectSecrets, makeRedactor, type Redactor } from '../../src/utils/redact';
import type { SelectedRequest } from '../../src/engine/run';
import { list, text, type CommandContext } from './command';
import { UsageError } from './errors';
import { findEnvironment, loadWorkspace, parseVarOverrides, resolveVariables } from './load';

export interface RunContext {
  root: string;
  ws: Workspace;
  env: Environment | null;
  /** Globals, environment and --var overrides. */
  variables: KeyValueItem[];
  /** The selection with inherited auth applied and collection/folder variables attached. */
  scoped: (selected: SelectedRequest[]) => SelectedRequest[];
  /** Throws UsageError when the environment is protected and one of these would change data. */
  guardProtected: (requests: { name: string; method?: string }[]) => void;
  /** Removes the secrets these requests could send. Use it on anything written or shown. */
  redactorFor: (selected: SelectedRequest[], rows?: Record<string, string>[]) => Redactor;
}

export const named = (selected: SelectedRequest[]) => selected.map((s) => ({ name: s.path.join(' / '), method: s.item.request.method }));

export const createGuard = (env: Environment | null, allowProtected: boolean) => (requests: { name: string; method?: string }[]) => {
  if (!env?.protected || allowProtected) return;
  const risky = requests.filter((r) => r.method && isMutatingMethod(r.method));
  if (!risky.length) return;
  const names = risky.slice(0, 5).map((r) => `${r.method} ${r.name}`).join(', ');
  throw new UsageError(
    `"${env.name}" is a protected environment and this would send ${names}${risky.length > 5 ? ` and ${risky.length - 5} more` : ''}. Pass --allow-protected to run it anyway.`
  );
};

/**
 * @param overrides `envName` and `vars` replace --env and --var, for commands that use a second environment.
 */
export const openWorkspace = async (
  folder: string,
  { o, io, c }: Pick<CommandContext, 'o' | 'io' | 'c'>,
  overrides: { envName?: string; vars?: string[]; quiet?: boolean } = {}
): Promise<RunContext> => {
  const { root, workspace: ws, warnings } = await loadWorkspace(folder);
  if (!overrides.quiet) for (const w of warnings) io.err(c.yellow(`! Skipped ${w}`));
  const envName = overrides.envName ?? text(o, 'env');
  const env = envName ? findEnvironment(ws, envName) : null;
  const { variables, forScope, missingSecrets } = resolveVariables(ws, env, parseVarOverrides(overrides.vars ?? list(o, 'var'), io.env));
  if (missingSecrets.length && !overrides.quiet) {
    io.err(c.yellow(`! ${missingSecrets.join(', ')} ${missingSecrets.length === 1 ? 'has' : 'have'} no value (secret values aren't committed). Pass --var NAME=value, or --var NAME to read it from the shell.`));
  }
  return {
    root,
    ws,
    env,
    variables,
    scoped: (selected) =>
      selected.map((sel) => {
        const scope = scopeOf(ws.collections, sel.item.id);
        const item = { ...sel.item, request: applyScope(sel.item.request, scope) };
        return { ...sel, item, variables: scope.variables.length ? forScope(scope) : variables };
      }),
    guardProtected: createGuard(env, o['allow-protected'] === true),
    redactorFor: (selected, rows) =>
      makeRedactor(collectSecrets([...variables, ...selected.flatMap((s) => s.variables ?? [])], selected.map((s) => s.item.request.auth), rows)),
  };
};
