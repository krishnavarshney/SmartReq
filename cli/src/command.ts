/** How a command plugs into the CLI. Each one lives in its own file under commands/. */
import type { ParseArgsConfig } from 'node:util';
import type { Io } from './main';
import type { Colors } from './report';

export type OptionValues = Record<string, string | boolean | (string | boolean)[] | undefined>;

export interface CommandContext {
  /** Everything after the command name that isn't an option. */
  args: string[];
  /** Shared options plus the command's own. */
  o: OptionValues;
  io: Io;
  /** Terminal colours, already off when they should be. */
  c: Colors;
  version: string;
}

export interface Command {
  name: string;
  /** One "smartreq <name> ..." line per form, with a short description, for the main help. */
  usage: [form: string, description: string][];
  /** The options section of the main help, without a heading. */
  help: string;
  /** Options only this command has. Shared ones (env, var, timeout, json...) are always available. */
  options: NonNullable<ParseArgsConfig['options']>;
  /** Returns the exit code: 0 passed, 1 something failed. Throw UsageError for 2. */
  run: (ctx: CommandContext) => Promise<number>;
}

export const text = (o: OptionValues, name: string) => o[name] as string | undefined;
export const flag = (o: OptionValues, name: string) => o[name] === true;
export const list = (o: OptionValues, name: string) => (o[name] as string[] | undefined) ?? [];
