import { exampleFromSchema } from '../../../src/utils/openapi';
import { flag, list, text, type Command } from '../command';
import { openWorkspace } from '../context';
import { makeContractCheck } from '../contract';
import { UsageError } from '../errors';
import { loadWorkspace, parseVarOverrides, resolveVariables } from '../load';
import { selectRequests } from '../select';

/** An editor that didn't fill in `${apiKey}` passes the text itself. */
const UNFILLED = /^\$\{[^{}]*\}$/;

export const mcpCommand: Command = {
  name: 'mcp',
  usage: [['smartreq mcp   <folder> [selector...] [options]', 'Let an AI editor find, send and test these requests (MCP over stdio)']],
  help: `
      --allow-writes        Let the assistant send POST, PUT, PATCH and DELETE. A protected environment
                            also needs --allow-protected
      --allow-write <sel>   Allow writes for one request or folder only; repeatable
      --allow-save          Let the assistant add new request files (it can't change existing ones)
      --expose <selector>   Give a request its own named tool with typed inputs; repeatable
      --rate-limit <n>      Most requests sent in a minute (default 60)
  Read-only unless you allow more. The assistant can't change the host or set credentials, and secret
  values are removed from what it sees. "--var NAME" reads a secret from the shell.
`,
  options: {
    'allow-writes': { type: 'boolean' },
    'allow-write': { type: 'string', multiple: true },
    'allow-save': { type: 'boolean' },
    expose: { type: 'string', multiple: true },
    'rate-limit': { type: 'string' },
  },
  run: async ({ args, o, io, c, version }) => {
    const [folder, ...selectors] = args;
    if (!folder) throw new UsageError('"smartreq mcp" needs the workspace folder, e.g. smartreq mcp ./api-tests');
    const whole = (name: string, fallback: number | undefined, min: number) => {
      const raw = text(o, name);
      if (raw === undefined) return fallback;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < min) throw new UsageError(`--${name} must be a whole number of at least ${min} (got "${raw}").`);
      return n;
    };
    const rateLimit = whole('rate-limit', 60, 1)!;
    const timeoutMs = whole('timeout', undefined, 0);

    // Editors start this in the background, where an exit is easy to miss. A secret that isn't
    // there yet is a note to the assistant instead.
    const shellNames: string[] = [];
    const vars: string[] = [];
    for (const raw of list(o, 'var')) {
      const name = raw.split('=')[0].trim();
      if (raw.includes('=')) {
        const value = raw.slice(raw.indexOf('=') + 1);
        vars.push(UNFILLED.test(value) ? `${name}=` : raw);
        if (UNFILLED.test(value)) io.err(c.yellow(`! ${name} was given as ${value}, so the editor didn't fill it in. It's treated as empty.`));
        continue;
      }
      if (!name) throw new UsageError(`--var "${raw}" has no name. Use --var NAME=value or --var NAME.`);
      shellNames.push(name);
      const value = io.env[name];
      if (value !== undefined && !UNFILLED.test(value)) vars.push(`${name}=${value}`);
      else {
        vars.push(`${name}=`);
        io.err(c.yellow(value === undefined ? `! ${name} isn't set in the environment, so requests that need it will fail.` : `! ${name} is the text ${value}: the editor didn't fill it in. Set ${name} where the editor starts, or in an env file it reads.`));
      }
    }

    const { root, workspace } = await loadWorkspace(folder);
    const allowWrite = list(o, 'allow-write');
    const expose = list(o, 'expose');
    for (const s of [selectors, allowWrite, expose]) if (s.length) selectRequests(workspace, s);
    const exposed = new Set(selectRequests(workspace, selectors).map((s) => s.item.id));
    const outside = [...allowWrite, ...expose].find((s) => !selectRequests(workspace, [s]).some((r) => exposed.has(r.item.id)));
    if (outside) throw new UsageError(`"${outside}" isn't inside what you asked to expose (${selectors.join(', ')}).`);

    let quiet = false;
    const load = async () => {
      const { warnings } = await loadWorkspace(folder);
      const ctx = await openWorkspace(folder, { o, io, c }, { vars, quiet });
      quiet = true;
      return { ...ctx, warnings, forScope: resolveVariables(ctx.ws, ctx.env, parseVarOverrides(vars, io.env)).forScope };
    };

    // Its own bundle: scripts/build-cli.mjs points this import at dist/mcp.mjs.
    const { serveMcp } = await import('../mcp/server');
    try {
      await serveMcp(
        {
          load,
          contractFor: (ws) => (flag(o, 'no-contract') ? undefined : makeContractCheck(ws)),
          exampleFromSchema,
          root,
          selectors,
          allowWrites: flag(o, 'allow-writes'),
          allowWrite,
          allowProtected: flag(o, 'allow-protected'),
          allowSave: flag(o, 'allow-save'),
          expose,
          rateLimit,
          timeoutMs,
          shellNames,
          version,
        },
        { signal: io.signal, log: io.err }
      );
    } catch (e) {
      // Errors from the other bundle are the same mistakes, but not the same class.
      if (e instanceof Error && ['UsageError', 'ToolError'].includes(e.name)) throw new UsageError(e.message);
      throw e;
    }
    return 0;
  },
};
