/**
 * Config that connects an AI editor to `smartreq mcp`. Formats checked in December 2026:
 *   Claude Code  https://code.claude.com/docs/en/mcp
 *   Cursor       https://cursor.com/docs/context/mcp
 *   VS Code      https://code.visualstudio.com/docs/copilot/reference/mcp-configuration
 */
import type { Collection, Environment, Folder, KeyValueItem, RequestNode } from '../types';
import { isSecretName } from './secrets';

export type McpEditor = 'claude' | 'cursor' | 'vscode';

export const MCP_EDITORS: Record<McpEditor, { label: string; file: string; next: string }> = {
  claude: { label: 'Claude Code', file: '.mcp.json', next: 'Save it in the root of your project. Claude Code asks before using it for the first time.' },
  cursor: { label: 'Cursor', file: '.cursor/mcp.json', next: 'Save it in your project, then turn the server on in Cursor settings.' },
  vscode: { label: 'VS Code', file: '.mcp.json', next: 'Save it in the root of your project. If the server is not found, turn on the setting chat.mcp.workspaceRootConfig.enabled.' },
};

const VARIABLE = /^[A-Za-z_]\w*$/;
/** Shells only allow letters, digits and "_" in a variable name. */
export const shellName = (name: string) => (VARIABLE.test(name) ? name : name.replace(/\W+/g, '_').replace(/^(\d)/, '_$1'));

/** Names of the secret variables this environment can use, from every level. Never values. */
export const secretVariableNames = (globals: KeyValueItem[], collections: Collection[], environment: Environment | undefined): string[] => {
  const nested = (nodes: (Collection | RequestNode)[]): KeyValueItem[] => nodes.flatMap((n) => (n.type === 'request' ? [] : [...((n as Collection | Folder).variables ?? []), ...nested(n.children)]));
  const names = new Map<string, string>();
  for (const v of [...globals, ...nested(collections), ...(environment?.variables ?? [])]) {
    const key = v.key.trim();
    if (key && v.enabled !== false && isSecretName(key)) names.set(key.toLowerCase(), key);
  }
  return [...names.values()];
};

export interface McpConfigInput {
  editor: McpEditor;
  /** The workspace folder, relative to the project. */
  folder: string;
  environment?: string;
  secretNames: string[];
  allowWrites?: boolean;
}

export const mcpConfig = ({ editor, folder, environment, secretNames, allowWrites }: McpConfigInput): string => {
  const path = folder.trim() || './api';
  const relative = !/^([/~\\]|[a-z]:|\$\{)/i.test(path);
  // Cursor doesn't say which folder it starts servers in, so the path is spelled out.
  const where = editor === 'cursor' && relative ? `\${workspaceFolder}/${path.replace(/^\.\/+/, '')}` : path;
  // One line per option, so a flag stays next to its value.
  const lines = [['-y', 'smartreq', 'mcp', where], ...(environment ? [['-e', environment]] : []), ...(allowWrites ? [['--allow-writes']] : []), ...secretNames.map((n) => ['--var', n])];
  const env = Object.fromEntries(secretNames.map((n) => [n, editor === 'cursor' ? `\${env:${shellName(n)}}` : `\${${shellName(n)}}`]));
  const server = {
    ...(editor === 'claude' ? {} : { type: 'stdio' }),
    command: 'npx',
    args: '@args',
    ...(secretNames.length ? { env } : {}),
    ...(editor === 'vscode' ? { tools: ['*'] } : {}),
  };
  const args = lines.map((line) => `        ${line.map((a) => JSON.stringify(a)).join(', ')}`).join(',\n');
  return JSON.stringify({ mcpServers: { smartreq: server } }, null, 2).replace('"@args"', () => `[\n${args}\n      ]`);
};
