import { describe, expect, it } from 'vitest';
import { collectSecrets, makeRedactor, REDACTED } from './redact';
import { isSecretName } from './secrets';

describe('isSecretName', () => {
  it('covers what files and links each used to miss', () => {
    for (const n of ['cookie', 'sessionId', 'pwd', 'privateKey', 'api_key', 'x-auth', 'authkey', 'Authorization', 'clientSecret', 'oauthUrl']) expect(isSecretName(n), n).toBe(true);
    for (const n of ['authorId', 'Author', 'baseUrl', 'userId', 'page']) expect(isSecretName(n), n).toBe(false);
  });
});

describe('redact', () => {
  const secret = 'p@ss word/1';
  const redact = makeRedactor([secret, '1']);

  it('removes known values in plain, URL-encoded, JSON-escaped and Base64 form', () => {
    for (const s of [secret, encodeURIComponent(secret), 'p%40ss+word%2F1', btoa(secret)]) expect(redact(`x ${s} y`)).toBe(`x ${REDACTED} y`);
    const quoted = makeRedactor(['ab"cd"ef']);
    expect(quoted('{"note": "is ab\\"cd\\"ef"}')).toBe(`{"note": "is ${REDACTED}"}`);
  });

  it('ignores very short values, so a secret of "1" does not blank everything', () => {
    expect(redact('id 1 of 11')).toBe('id 1 of 11');
  });

  it('removes secret-named headers, fields, cookies and query values, and keeps types and references', () => {
    expect(
      redact({
        url: 'https://x.test/a?access_token=abc&page=2',
        headers: [{ key: 'X-Api-Key', value: 'k' }, { key: 'Accept', value: '*/*' }],
        body: '{"password":"p","age":3}',
        form: 'user=a&pwd=b',
        response: { token: 't', tokenCount: 5, session: { id: 1 }, csrfToken: null },
        cookies: [{ name: 'sid', value: 'v', secure: true }],
        template: { token: '{{token}}' },
      })
    ).toEqual({
      url: `https://x.test/a?access_token=${REDACTED}&page=2`,
      headers: [{ key: 'X-Api-Key', value: REDACTED }, { key: 'Accept', value: '*/*' }],
      body: `{"password":"${REDACTED}","age":3}`,
      form: `user=a&pwd=${REDACTED}`,
      response: { token: REDACTED, tokenCount: 5, session: { id: 1 }, csrfToken: null },
      cookies: [{ name: 'sid', value: REDACTED, secure: true }],
      template: { token: '{{token}}' },
    });
  });

  it('leaves untouched bodies byte for byte', () => {
    const body = '{ "a":1,\n "b" : [1,2] }';
    expect(redact(body)).toBe(body);
  });

  it('collects variables, rows and auth, resolving references', () => {
    const found = collectSecrets(
      [{ key: 'partner', value: 'resolved-value' }, { key: 'apiKey', value: 'key-value' }, { key: 'baseUrl', value: 'https://x.test' }],
      [{ type: 'bearer', token: '{{partner}}' }, { type: 'basic', basicUser: 'u', basicPass: 'pass-word' }, undefined],
      [{ id: '7', password: 'row-secret' }]
    );
    expect(found.sort()).toEqual(['key-value', 'pass-word', 'resolved-value', 'row-secret', btoa('u:pass-word')].sort());
  });
});
