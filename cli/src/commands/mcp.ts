import type { Command } from '../command';
import { UsageError } from '../errors';

export const mcpCommand: Command = {
  name: 'mcp',
  usage: [],
  help: '',
  options: {},
  run: async () => {
    throw new UsageError('"smartreq mcp" isn\'t available yet.');
  },
};
