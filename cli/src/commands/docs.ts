import type { Command } from '../command';
import { UsageError } from '../errors';

export const docsCommand: Command = {
  name: 'docs',
  usage: [],
  help: '',
  options: {},
  run: async () => {
    throw new UsageError('"smartreq docs" isn\'t available yet.');
  },
};
