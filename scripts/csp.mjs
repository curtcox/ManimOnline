// Writes each page's Content-Security-Policy from scripts/csp.json and fragment-kit.config.json.
// A fork changes its hosts in the config, then runs this. --check only reports a page that is out of date.
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createConfig } from '../vendor/fragment-kit-v0.12.1/src/core/config.js';

const META = /(<meta http-equiv="Content-Security-Policy" content=")[^"]*(">)/;

/** One policy, with {service}, {content}, {ai} and {<config key>} replaced by the config's values. */
export function policy(directives, input) {
  const config = createConfig(input, { document: null }), origin = base => new URL(base).origin;
  const hosts = {
    service: origin(config.hashbin.serviceBase), content: origin(config.hashbin.contentBase),
    ai: [...new Set(Object.values(input.ai?.deployments ?? {}).flatMap(deployment => deployment.host ? [origin(deployment.host)] : []))].join(' '),
  };
  const fill = (_, name) => {
    const value = Object.hasOwn(hosts, name) ? hosts[name] : input[name];
    if (typeof value !== 'string' || /[;,"\r\n]/.test(value)) throw new Error(`The policy has no usable value for {${name}}.`);
    return value;
  };
  return Object.entries(directives).map(([name, sources]) => `${name} ${sources.replace(/\{(\w+)\}/g, fill)}`.replace(/ +/g, ' ').trimEnd()).join('; ');
}

/** The page with its policy replaced. */
export function withPolicy(html, text) {
  if (!META.test(html)) throw new Error('The page has no Content-Security-Policy to replace.');
  return html.replace(META, (_, before, after) => before + text + after);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = new URL('../', import.meta.url), read = file => fs.readFile(new URL(file, root), 'utf8');
  const config = JSON.parse(await read('fragment-kit.config.json'));
  for (const [page, directives] of Object.entries(JSON.parse(await read('scripts/csp.json')))) {
    const html = await read(page), next = withPolicy(html, policy(directives, config));
    if (next === html) continue;
    if (process.argv.includes('--check')) throw new Error(`${page}'s security policy is out of date. Run node scripts/csp.mjs.`);
    await fs.writeFile(new URL(page, root), next);
    console.log(`Updated ${page}.`);
  }
}
