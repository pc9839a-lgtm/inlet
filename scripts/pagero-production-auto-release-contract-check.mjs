import assert from 'node:assert/strict';
import fs from 'node:fs';

const release = fs.readFileSync('.github/workflows/deploy-cloudflare.yml','utf8');
const qa = fs.readFileSync('.github/workflows/qa.yml','utf8');
const checks = [
  ['QA-only completion trigger', /workflow_run:\s*\n\s+workflows: \["QA"\]\s*\n\s+types: \[completed\]\s*\n\s+branches: \[main\]/.test(release)],
  ['Manual fallback preserved', release.includes('workflow_dispatch:') && release.includes('I_APPROVE_PAGERO_PRODUCTION_DEPLOY')],
  ['Only first-party main push QA success may auto deploy', release.includes("github.event.workflow_run.event == 'push'") && release.includes("github.event.workflow_run.head_branch == 'main'") && release.includes("github.event.workflow_run.conclusion == 'success'")],
  ['Auto event body confirms repository provenance', release.includes('run.head_repository?.full_name !== repository') && release.includes('event.repository?.full_name !== repository')],
  ['Required workflow-run name, status, SHA verified', release.includes("run.name !== 'QA'") && release.includes("run.status !== 'completed'") && release.includes('run.head_sha !== sha')],
  ['Production uses exact QA proven SHA', release.includes("github.event.workflow_run.head_sha || inputs.expected_sha") && release.includes('head_sha=$APPROVED_SHA')],
  ['Current main checked before build', release.includes("main?.commit?.sha !== sha")],
  ['Current main checked again before deployment', release.includes('node - /tmp/pagero-main-before-upload.json "\${{ steps.source.outputs.sha }}"')],
  ['Approved SHA used for build and deploy', release.includes('echo "sha=$APPROVED_SHA" >> "$GITHUB_OUTPUT"') && release.includes('echo "sha=\${{ steps.approval.outputs.sha }}"')],
  ['No concurrent overwrites of production deploys', release.includes('group: inlet-cloudflare-production') && release.includes('cancel-in-progress: false')],
  ['Production environment and audited Cloudflare path preserved', release.includes('environment: production') && release.includes('Verify Cloudflare Git auto-deploy is disabled')],
  ['Tests production browser, save roundtrip, and integrations', release.includes('Verify production D1 save roundtrip') && release.includes('Verify CallTag external integration CRUD') && release.includes('PageRo production browser')],
  ['QA runs on main pushes', /push:\s*\n\s+branches:\s*\n\s+- main/.test(qa)],
];
for(const [name,pass] of checks){assert.equal(pass,true,name);console.log('ok - '+name);}
console.log('production auto release contract: '+checks.length+' checks passed');

import { canonicalDeployment, chooseScope, parseChanges, ISOLATED_FILES, validatePublicHtml } from './pagero-adsense-deploy-scope.mjs';

const step = name => {
  const start = release.indexOf('      - name: ' + name + '\n');
  assert.notEqual(start, -1, name);
  const end = release.indexOf('\n      - name: ', start + 1);
  return release.slice(start, end === -1 ? undefined : end);
};
const guardedMutations = [
  'Ensure production session secret',
  'Ensure production custom-domain provider secrets',
  'Rotate production save QA secret',
  'Verify production D1 save roundtrip',
  'Verify CallTag external integration CRUD',
  'Restore verified CallTag Google Play subscriptions',
];
const scopeGate = 'Verify active production diff and release scope';
const gatePosition = release.indexOf('      - name: ' + scopeGate);
assert.ok(gatePosition > 0, 'scope must be evaluated before production mutations');
for (const name of guardedMutations) {
  const body = step(name);
  assert.match(body, /^        if: steps\.release_scope\.outputs\.scope == 'standard'(?:\s*&&|\s*$)/m,
    name + ' must be unreachable on the adsense_only release');
  assert.ok(release.indexOf('      - name: ' + name) > gatePosition, name + ' must follow scope guard');
}
const secretCheck = step('Confirm existing production secret bindings without changing them');
assert.match(secretCheck, /if: steps\.release_scope\.outputs\.scope == 'adsense_only'/);
assert.match(secretCheck, /wrangler pages secret list/);
assert.doesNotMatch(secretCheck, /\b(?:put|delete)\b/);
assert.match(step('Checkout tested source'), /fetch-depth: 0/);
assert.match(step(scopeGate), /PAGERO_DEPLOY_REQUESTED_SCOPE:.*inputs\.release_scope.*'standard'/);
assert.match(step('Recheck active production deployment and release scope before upload'), /PAGERO_EXPECTED_DEPLOYMENT_ID:.*outputs\.deployment_id/);
assert.match(step('Recheck active production deployment and release scope before upload'), /PAGERO_EXPECTED_DEPLOYMENT_SHA:.*outputs\.base_sha/);
assert.ok(release.indexOf('      - name: Recheck active production deployment and release scope before upload') <
  release.indexOf('      - name: Deploy assets and Pages Functions'));
assert.match(step('Verify PageRo public browser launch smoke'), /INLET_PRODUCTION_QA_INCLUDE_AUTHENTICATED: '0'/);
assert.match(step('Verify PageRo public browser launch smoke'), /INLET_PRODUCTION_QA_INCLUDE_MOCKS: '0'/);
assert.match(step('Record deployment result'), /release_scope" = "standard" \] && \[ "\$production_save_outcome"/);
assert.match(step('Record deployment result'), /release_scope" = "standard" \] && \[ "\$calltag_external_smoke_outcome"/);
assert.match(step('Fail when PageRo browser, readiness, deployment, live save, or external smoke failed'),
  /scope == 'standard'.*production_save\.outcome != 'success'/);
assert.match(step('Fail when PageRo browser, readiness, deployment, live save, or external smoke failed'),
  /scope == 'standard'.*calltag_external_smoke\.outcome != 'success'/);

// Pure decision and provenance tests; never call any production service in CI.
const sha = 'a'.repeat(40);
const fixture = { success: true, result: { name: 'inlet', production_branch: 'main',
  canonical_deployment: { id: 'active-deploy', environment: 'production',
    latest_stage: { status: 'success' },
    deployment_trigger: { metadata: { branch: 'main', commit_hash: sha, commit_dirty: false } } } } };
assert.deepEqual(canonicalDeployment(fixture), { sha, id: 'active-deploy' });
for (const mutate of [
  f => { f.success = false; },
  f => { f.result.production_branch = 'preview'; },
  f => { f.result.canonical_deployment.environment = 'preview'; },
  f => { f.result.canonical_deployment.deployment_trigger.metadata.commit_hash = '123'; },
  f => { f.result.canonical_deployment.deployment_trigger.metadata.commit_dirty = true; },
  f => { f.result.canonical_deployment.latest_stage.status = 'failure'; },
  f => { delete f.result.canonical_deployment; },
]) {
  const invalid = structuredClone(fixture);
  mutate(invalid);
  assert.throws(() => canonicalDeployment(invalid), /metadata/);
}

const path = 'functions/lib/publicPageMeta.js';
const ad = parseChanges('M\0' + path + '\0');
assert.deepEqual(ad, [{ status: 'M', path }]);
assert.deepEqual(parseChanges(''), []);
assert.throws(() => parseChanges('M\0'), /Invalid/);
assert.throws(() => parseChanges('R100\0x\0y\0'), /Invalid/);
const setup = [...ISOLATED_FILES].map(path => ({ status: 'M', path }));
const plain = [{ status: 'M', path: 'src/App.jsx' }];
const choose = (event, requested, changes, headChanges = changes) => chooseScope({ event, requested, changes, headChanges });
assert.equal(choose('workflow_run', 'standard', plain), 'standard');
assert.equal(choose('workflow_dispatch', 'standard', plain), 'standard');
assert.equal(choose('workflow_dispatch', 'adsense_only', ad), 'adsense_only');
assert.equal(choose('workflow_dispatch', 'adsense_only', setup), 'adsense_only');
assert.throws(() => choose('workflow_run', 'standard', ad), /blocked/);
assert.throws(() => choose('workflow_dispatch', 'standard', ad), /blocked/);
assert.throws(() => choose('workflow_run', 'adsense_only', ad), /manual/);
assert.throws(() => choose('workflow_dispatch', 'adsense_only', [...ad, ...plain]), /refused/);
assert.throws(() => choose('workflow_run', 'standard', [...ad, ...plain]), /blocked/);
assert.throws(() => choose('workflow_dispatch', 'adsense_only', [{ status: 'D', path }]), /refused/);
assert.throws(() => choose('workflow_dispatch', 'adsense_only', [{ status: 'T', path }]), /refused/);
assert.throws(() => choose('workflow_run', 'standard', [], ad), /blocked/);
assert.throws(() => choose('workflow_dispatch', 'adsense_only', [], ad), /refused/);
assert.throws(() => choose('workflow_dispatch', 'unknown', ad), /Unknown/);
assert.throws(() => choose('workflow_dispatch', 'adsense_only', plain), /refused/);
console.log('Adsense-only manual release scope: active production diff, rejected mixed/automatic/repeat release, existing bindings, all six production write steps gated.');

const meta = '<meta name="google-adsense-account" content="ca-pub-test">';
const loader = '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-test"></script>';
const slot = '<ins class="adsbygoogle"></ins>';
validatePublicHtml('/embed/', '<div id="root"></div>');
assert.throws(() => validatePublicHtml('/embed/', meta), /Protected embed/);
assert.throws(() => validatePublicHtml('/embed/', loader), /Protected embed/);
assert.throws(() => validatePublicHtml('/embed/', slot), /Protected embed/);
validatePublicHtml('/', meta + '<script src="/c63-assets/index-pagero-main-fix-20260615.js"></script>');
assert.throws(() => validatePublicHtml('/', meta + loader), /Protected root/);
validatePublicHtml('/life/car/car-inspection-period/', loader + slot);
assert.throws(() => validatePublicHtml('/life/car/car-inspection-period/', '<article>Content</article>'), /lost/);
assert.match(step('Verify adsense-only public response isolation'), /scope == 'adsense_only'.*pagero_browser_smoke\.outcome == 'success'/);
assert.match(step('Verify adsense-only public response isolation'), /verify-public/);
assert.match(step('Fail when PageRo browser, readiness, deployment, live save, or external smoke failed'), /scope == 'adsense_only'.*adsense_public_smoke\.outcome != 'success'/);
console.log('Adsense-only public response checks: PASS (synthetic HTML; live check runs only after isolated deploy).');
