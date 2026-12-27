/**
 * Names in a workspace are user text, and a pipeline file is code. Everything here is about
 * keeping the first from becoming the second.
 */
import { slugify } from '../../storage/fileFormat';
import type { Environment, Flow, Workspace } from '../../types';

/** A problem the user has to fix before a pipeline can be written. The message says what to do. */
export class CiError extends Error {}

/** How the CLI matches a name in a selector, --env or a flow name: ignoring case, or by slug. */
export const nameMatches = (name: string, want: string) => name.toLowerCase() === want.toLowerCase() || slugify(name) === slugify(want);

/** Always a double-quoted scalar, which YAML shares with JSON apart from a few line breaks. */
export const yamlString = (value: string) =>
  JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** One line of comment text: a line break here would end the comment. */
export const commentText = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\ufeff]+/g, ' ');

/** A word for a POSIX shell, for commands shown to people. */
export const shellWord = (value: string) => (/^[\w./:@%+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);

/** Expressions are evaluated before YAML values reach the shell, so quoting can't make one safe. */
export const refuseExpressions = (value: string, what: string) => {
  if (/\$\{\{|\$\[\[/.test(value)) throw new CiError(`The ${what} ${JSON.stringify(value)} contains "\${{" or "$[[", which CI systems run as code. Rename it.`);
  if (value.includes('\0')) throw new CiError(`The ${what} ${JSON.stringify(value)} contains a null character. Rename it.`);
  return value;
};

/** `apiKey` becomes `API_KEY`. Empty when nothing in the name can be used. */
export const secretNameFor = (variable: string, prefix = '') => {
  const words = variable
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  if (!words) return '';
  const name = prefix ? `${prefix.replace(/_+$/, '').toUpperCase()}_${words}` : words;
  // GitHub refuses names that start with a digit or GITHUB_, and GitLab sets CI_ and GITLAB_ itself.
  return /^(\d|GITHUB_|CI$|CI_|GITLAB_|RUNNER_|ACTIONS_|SMARTREQ_)/.test(name) ? `API_${name}` : name;
};

/** Names that change how the shell, Node, npm or the CI runner behaves. */
const RESERVED = /^(path|home|shell|ifs|env|tmpdir|user|pwd|oldpwd|ps\d|prompt_command|https?_proxy|no_proxy|all_proxy|ci|bash.*|ld_.*|dyld_.*|node_.*|npm_.*|git_.*|github_.*|runner_.*|actions_.*|ci_.*|gitlab_.*|smartreq_.*|ssh_.*|ssl_.*|alert_webhook_url)$/i;

/** Whether a variable can be handed over as an environment variable of the same name (`--var apiKey`). */
export const isShellName = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !RESERVED.test(name);

/** The workspace folder as a path inside the repository, always starting with "." */
export const repoPath = (dir: string) => {
  const parts = dir.trim().replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
  if (/^([/\\]|[A-Za-z]:)/.test(dir.trim()) || parts.includes('..')) throw new CiError(`"${dir}" isn't a folder inside the repository. Use a path such as ./api.`);
  return parts.length ? `./${parts.join('/')}` : '.';
};

/** A selector the CLI resolves to exactly this node. `ids` are the node and its parents, collection first. */
export const selectorFor = (ws: Workspace, ids: string[]): string => {
  let siblings: { id: string; name: string; children?: unknown }[] = ws.collections;
  const parts: string[] = [];
  for (const id of ids) {
    const node = siblings.find((n) => n.id === id);
    if (!node) throw new CiError('One of the selected requests no longer exists.');
    // The CLI takes the first match, trims each part and splits on "/".
    const part = [node.name, slugify(node.name)].find((p) => !p.includes('/') && p.trim() === p && p !== '' && siblings.find((n) => nameMatches(n.name, p)) === node);
    if (!part) throw new CiError(`The CLI can't tell "${node.name}" apart from another name next to it. Rename one of them so they differ in Latin letters or digits.`);
    parts.push(part);
    siblings = (node.children as typeof siblings) ?? [];
  }
  return parts.join('/');
};

/** The CLI picks the first environment or flow whose name matches: make sure that's the one meant. */
export const checkUnambiguous = (all: (Environment | Flow)[], item: Environment | Flow, what: string) => {
  if (all.find((x) => nameMatches(x.name, item.name)) !== item) {
    throw new CiError(`Another ${what} has a name the CLI can't tell apart from "${item.name}". Rename one of them so they differ in Latin letters or digits.`);
  }
  return item.name;
};
