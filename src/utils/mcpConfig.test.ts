import { describe, expect, it } from 'vitest';
import type { Collection, Environment } from '../types';
import { mcpConfig, secretVariableNames, shellName, type McpEditor } from './mcpConfig';

const kv = (key: string, value = '', enabled = true) => ({ id: 1, key, value, enabled });
const environment: Environment = { id: 'e', name: 'Staging "EU"', variables: [kv('apiKey', 'SENTINEL-value'), kv('baseUrl', 'http://x'), kv('oldToken', 'SENTINEL-off', false)] };
const collections = [{ id: 'c', type: 'collection', name: 'C', children: [{ id: 'f', type: 'folder', name: 'F', children: [], variables: [kv('client-secret', 'SENTINEL-nested')] }], variables: [kv('APIKEY')] }] as unknown as Collection[];
const names = secretVariableNames([kv('sessionId', 'SENTINEL-global')], collections, environment);
const make = (editor: McpEditor, extra = {}) => mcpConfig({ editor, folder: './api', environment: environment.name, secretNames: names, ...extra });
const server = (text: string) => JSON.parse(text).mcpServers.smartreq;

describe('mcpConfig', () => {
  it('lists secret names from every level once, and never values', () => {
    expect(names).toEqual(['sessionId', 'apiKey', 'client-secret']);
    for (const e of ['claude', 'cursor', 'vscode'] as const) expect(make(e)).not.toContain('SENTINEL');
  });

  it('writes what each editor documents', () => {
    const args = ['-y', 'smartreq', 'mcp', './api', '-e', 'Staging "EU"', '--var', 'sessionId', '--var', 'apiKey', '--var', 'client-secret'];
    expect(server(make('claude'))).toEqual({ command: 'npx', args, env: { sessionId: '${sessionId}', apiKey: '${apiKey}', 'client-secret': '${client_secret}' } });
    expect(server(make('vscode'))).toMatchObject({ type: 'stdio', args, tools: ['*'], env: { apiKey: '${apiKey}' } });
    expect(server(make('cursor'))).toMatchObject({ type: 'stdio', args: expect.arrayContaining(['${workspaceFolder}/api']), env: { apiKey: '${env:apiKey}' } });
  });

  it('is read-only unless asked, and leaves absolute paths alone', () => {
    expect(make('claude')).not.toContain('allow-writes');
    expect(server(make('claude', { allowWrites: true })).args).toContain('--allow-writes');
    expect(server(make('cursor', { folder: '/srv/api' })).args).toContain('/srv/api');
    expect(server(mcpConfig({ editor: 'claude', folder: ' ', secretNames: [] }))).toEqual({ command: 'npx', args: ['-y', 'smartreq', 'mcp', './api'] });
  });

  it('makes a name a shell accepts', () => {
    expect([shellName('api-key'), shellName('2fa token'), shellName('ok_1')]).toEqual(['api_key', '_2fa_token', 'ok_1']);
  });
});
