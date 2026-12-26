import type { Command } from '../command';
import { UsageError } from '../errors';

export const compareCommand: Command = {
  name: 'compare',
  usage: [],
  help: '',
  options: {},
  run: async () => {
    throw new UsageError('"smartreq compare" isn\'t available yet.');
  },
};
