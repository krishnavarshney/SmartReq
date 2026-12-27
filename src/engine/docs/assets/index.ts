/**
 * The site's own files, as text and bytes. `?raw` and `?inline` are Vite's; scripts/build-cli.mjs
 * teaches esbuild the same two, so the app, the tests and the CLI all load them from here.
 * IBM Plex is under the SIL Open Font License, which allows this and asks that it travels along.
 */
import plexLicense from '../../../../node_modules/@fontsource-variable/ibm-plex-sans/LICENSE?raw';
import monoLicense from '../../../../node_modules/@fontsource/ibm-plex-mono/LICENSE?raw';
import sans from '../../../../node_modules/@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2?inline';
import mono400 from '../../../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2?inline';
import mono500 from '../../../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2?inline';
import type { SiteAssets } from '../site';
import css from './site.css?raw';
import script from './site.js?raw';
import themeScript from './theme.js?raw';

const bytes = (dataUrl: string) => Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), (c) => c.charCodeAt(0));

export const siteAssets = (): SiteAssets => ({
  css,
  script,
  themeScript,
  fonts: { 'ibm-plex-sans.woff2': bytes(sans), 'ibm-plex-mono-400.woff2': bytes(mono400), 'ibm-plex-mono-500.woff2': bytes(mono500) },
  fontLicense: `IBM Plex Sans\n\n${plexLicense}\n\nIBM Plex Mono\n\n${monoLicense}`,
});
