const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const config = JSON.parse(read('fragment-kit.config.json')), pages = JSON.parse(read('scripts/csp.json'));
test('a fork changes its hosts in the config, and every security policy follows', async () => {
  const { policy, withPolicy } = await import('../scripts/csp.mjs');
  const deployments = { [config.canonicalOrigin]: { connection: 'host', host: 'https://ai.fork.example/v1/' } };
  const fork = { ...config, hashbin: { serviceBase: 'https://hash.fork.example/', contentBase: 'https://cid.fork.example/' }, ai: { ...config.ai, deployments } };
  for (const [page, directives] of Object.entries(pages)) {
    assert.equal(withPolicy(read(page), policy(directives, config)), read(page), page + ' is current');
    const text = policy(directives, fork);
    assert.doesNotMatch(text, /hashbin\.(org|page)|256t\.us|[{}]/, page);
    assert.match(text, /frame-src [^;]*https:\/\/ai\.fork\.example(?= |;)/);
  }
  assert.match(policy({ 'frame-src': "'self' {ai}" }, { ...config, ai: { ...config.ai, deployments: { [config.canonicalOrigin]: { connection: 'direct' } } } }), /^frame-src 'self'$/);
  assert.throws(() => policy({ 'img-src': '{missing}' }, config), /no usable value/);
  assert.throws(() => policy({ 'img-src': '{slug}' }, { ...config, slug: 'a; script-src *' }));
  assert.throws(() => withPolicy('<html>', 'x'), /no Content-Security-Policy/);
});
