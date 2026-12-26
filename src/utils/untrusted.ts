/**
 * Put values we don't trust (from a model or a fuzzer) into a request template so they can
 * only ever be data. Plain interpolation inserts text as it is, which lets `../admin` move
 * a path and `a","role":"admin` add a JSON field.
 */

/** The value can't be used safely where the template puts it. Nothing was sent. */
export class UntrustedValueError extends Error {}

export type TemplateContext = 'path' | 'query' | 'header' | 'json' | 'graphql' | 'plain';

const PLACEHOLDER = /\{\{(.+?)\}\}/g;
const refuse = (name: string, why: string): never => {
  throw new UntrustedValueError(`{{${name}}} ${why}`);
};

/** Is `index` inside a JSON string literal? */
const insideJsonString = (text: string, index: number) => {
  let inside = false;
  for (let i = 0; i < index; i++) {
    if (text[i] === '\\' && inside) i++;
    else if (text[i] === '"') inside = !inside;
  }
  return inside;
};

/** Where the URL's host ends. -1 when there's no path yet, so everything is still host. */
const pathStart = (url: string) => {
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(url)?.[0].length ?? (url.startsWith('//') ? 2 : 0);
  return url.indexOf('/', scheme);
};

export const checkPathValue = (name: string, value: string) => {
  if (!value) refuse(name, 'is empty, which would change the path');
  if (value === '.' || value === '..') refuse(name, `can't be "${value}" in a path`);
  return value;
};

/**
 * Fill the untrusted placeholders in `text`, whose trusted ones are already filled.
 * @param untrusted Lower-cased name → value.
 */
export const fillUntrusted = (text: string, untrusted: Map<string, string>, context: TemplateContext): string => {
  if (!text || !untrusted.size) return text;
  const start = context === 'path' ? pathStart(text) : 0;
  const filled = text.replace(PLACEHOLDER, (whole, rawName: string, index: number) => {
    const name = rawName.trim();
    const value = untrusted.get(name.toLowerCase());
    if (value === undefined) return whole;
    switch (context) {
      case 'path':
        if (start === -1 || index < start) refuse(name, 'decides which host the request goes to, so it can\'t be set here');
        return encodeURIComponent(checkPathValue(name, value));
      case 'query':
        return encodeURIComponent(value);
      case 'header':
        // eslint-disable-next-line no-control-regex
        if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(value)) refuse(name, 'has a line break or control character, which a header can\'t carry');
        return value;
      case 'json': {
        if (insideJsonString(text, index)) return JSON.stringify(value).slice(1, -1);
        try {
          return JSON.stringify(JSON.parse(value));
        } catch {
          return refuse(name, 'is used as a JSON value here, so it must be a number, true, false, null, an object, an array or a quoted string');
        }
      }
      case 'graphql':
        if (!/^[\w.-]*$/.test(value)) refuse(name, 'is inside the GraphQL query text, where only letters, digits, "_", "-" and "." are allowed. Use a GraphQL variable instead');
        return value;
      default:
        return value;
    }
  });
  if (context === 'path') {
    // "{{a}}{{b}}" can build a dot segment out of two harmless values.
    const templateSegments = text.split('/');
    filled.split('/').forEach((segment, i) => {
      if (/^\.{1,2}$/.test(segment) && segment !== templateSegments[i]) throw new UntrustedValueError(`The values given turn part of the path into "${segment}"`);
    });
  }
  return filled;
};
