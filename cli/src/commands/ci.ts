import type { Command } from '../command';
import { UsageError } from '../errors';

export const ciCommand: Command = {
  name: 'ci',
  usage: [],
  help: '',
  options: {},
  run: async () => {
    throw new UsageError('"smartreq ci" isn\'t available yet.');
  },
};
