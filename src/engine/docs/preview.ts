/** One page of a site as a single document, for the preview in the app. */
import type { SiteFiles } from './site';

const FRAME_POLICY = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'";

const base64 = (bytes: Uint8Array) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

/**
 * The published page with its styles, fonts and icon written into it. Its scripts are dropped:
 * the frame that shows it doesn't allow any.
 */
export const previewPage = (files: SiteFiles, path: string, theme: 'light' | 'dark'): string => {
  const css = String(files['assets/site.css'])
    .replace(/url\(([\w.-]+\.woff2)\)/g, (_, name: string) => `url(data:font/woff2;base64,${base64(files[`assets/${name}`] as Uint8Array)})`)
    .replace(/<\//g, '<\\/');
  const icon = `data:image/svg+xml;base64,${base64(new TextEncoder().encode(String(files['assets/icon.svg'])))}`;
  return String(files[path])
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, () => `<meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}">`)
    .replace(/<link rel="icon"[^>]*>\n/, '')
    .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`)
    .replace(/<script src="[^"]*"( defer)?><\/script>\n/g, '')
    .replace(/<html /, `<html data-theme="${theme}" `)
    .replace(/src="[^"]*assets\/icon\.svg"/g, `src="${icon}"`);
};

/** Where a link on a page leads: another page, a place on this one, or out of the site. */
export const previewTarget = (files: SiteFiles, from: string, href: string): { path: string; hash: string } | undefined => {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return undefined;
  const url = new URL(href, `http://site.invalid/${from}`);
  const path = decodeURIComponent(url.pathname.slice(1));
  return path.endsWith('.html') && files[path] !== undefined ? { path, hash: url.hash.slice(1) } : undefined;
};
