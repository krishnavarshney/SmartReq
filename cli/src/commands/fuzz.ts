import type { Command } from '../command';
import { UsageError } from '../errors';

export const fuzzCommand: Command = {
  name: 'fuzz',
  usage: [],
  help: '',
  options: {},
  run: async () => {
    throw new UsageError('"smartreq fuzz" isn\'t available yet.');
  },
};
