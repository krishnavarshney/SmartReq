/**
 * The one rule for "does this name usually hold a secret?". Workspace files, share links,
 * reports and prompts all use it, so a name can't be safe in one place and secret in another.
 */

// `auth` counts (x-auth, authKey, authorization), but author, authority and authored don't.
const SECRET_NAME = /token|secret|passw|passphrase|pwd|api[-_. ]?key|auth(?!or(?!i[sz]))|credential|private|cookie|session/i;

export const isSecretName = (name: string): boolean => SECRET_NAME.test(name);
