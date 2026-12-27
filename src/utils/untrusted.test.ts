import { describe, expect, it } from 'vitest';
import { buildFinalRequest } from '../api';
import type { ApiRequest } from '../types';
import { createDefaultRequest } from './collection';
import { UntrustedValueError } from './untrusted';

const kv = (key: string, value: string, extra = {}) => ({ id: 1, key, value, enabled: true, ...extra });
const env = [kv('baseUrl', 'https://api.test/v1'), kv('host', 'api.test')];
const build = (patch: Partial<ApiRequest>, data: Record<string, string>) =>
  buildFinalRequest({ ...createDefaultRequest(), auth: { type: 'none' }, ...patch }, data, env, { untrusted: Object.keys(data) });
const json = (template: string, data: Record<string, string>) => build({ method: 'POST', url: '{{baseUrl}}/x', body: { type: 'json', jsonBody: template } }, data).body;

describe('untrusted values', () => {
  it('stay inside their path segment', () => {
    expect(build({ url: '{{baseUrl}}/users/{{id}}' }, { id: '../admin?x=1#y' }).url).toBe('https://api.test/v1/users/..%2Fadmin%3Fx%3D1%23y');
    for (const id of ['', '.', '..']) expect(() => build({ url: '{{baseUrl}}/users/{{id}}' }, { id }), id).toThrow(UntrustedValueError);
    expect(() => build({ url: '{{baseUrl}}/users/{{a}}{{b}}/x' }, { a: '.', b: '.' })).toThrow(UntrustedValueError);
    expect(() => build({ url: '{{baseUrl}}/a/.{{a}}/x' }, { a: '.x' })).not.toThrow();
  });

  it('cannot choose the host', () => {
    for (const url of ['{{baseUrl}}/users', 'https://{{host}}/users', 'https://api.test{{host}}/users', '{{host}}']) {
      expect(() => build({ url }, { baseUrl: 'https://evil.test', host: 'evil.test' }), url).toThrow(/which host/);
    }
  });

  it('are checked in :name path variables too', () => {
    const request = { url: '{{baseUrl}}/users/:id', pathVariables: [kv('id', '{{id}}')] };
    expect(build(request, { id: 'a/b' }).url).toBe('https://api.test/v1/users/a%2Fb');
    expect(() => build(request, { id: '..' })).toThrow(UntrustedValueError);
  });

  it('are always encoded in the query, even with encoding off', () => {
    expect(build({ url: '{{baseUrl}}/x', queryParams: [kv('q', '{{q}}', { encode: false })] }, { q: 'a&admin=1' }).url).toBe('https://api.test/v1/x?q=a%26admin%3D1');
  });

  it('cannot add JSON fields', () => {
    const attack = 'a","role":"admin';
    expect(JSON.parse(json('{"n":"{{n}}"}', { n: attack }) as string)).toEqual({ n: attack });
    expect(JSON.parse(json('{"a\\"b":"x{{n}}y","c":{{m}}}', { n: '"', m: ' {"d":1} ' }) as string)).toEqual({ 'a"b': 'x"y', c: { d: 1 } });
    expect(() => json('{"n":{{n}}}', { n: '1,"role":"admin"' })).toThrow(UntrustedValueError);
  });

  it('cannot split headers or rewrite a GraphQL query', () => {
    expect(() => build({ url: '{{baseUrl}}/x', headers: [kv('X-A', '{{h}}')] }, { h: 'a\r\nX-B: 1' })).toThrow(UntrustedValueError);
    expect(() => build({ method: 'POST', url: '{{baseUrl}}/x', body: { type: 'graphql', graphqlQuery: '{ user(id: "{{id}}") { name } }' } }, { id: '1") { name } x: secret(a: "' })).toThrow(UntrustedValueError);
  });

  it('leave other callers alone', () => {
    const request = { ...createDefaultRequest(), url: '{{baseUrl}}/users/{{id}}' };
    expect(buildFinalRequest(request, { id: 'a/b?c=1' }, env).url).toContain('/users/a/b');
  });
});
