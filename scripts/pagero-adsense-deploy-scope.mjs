import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Only the reviewed adsense shell fix, its verification, and this release gate
// may be included in an isolated release. New runtime paths are not implicit.
export const ISOLATED_FILES = new Set([
  'functions/lib/publicPageMeta.js',
  'scripts/adsense-customer-page-isolation-quality-check.mjs',
  '.github/workflows/deploy-cloudflare.yml',
  'scripts/pagero-adsense-deploy-scope.mjs',
  'scripts/pagero-production-auto-release-contract-check.mjs',
  'docs/PAGERO_MAINTENANCE_HANDOFF_KO.md',
]);
const ADSENSE_INTENT_FILES = new Set([
  'functions/lib/publicPageMeta.js',
  'scripts/adsense-customer-page-isolation-quality-check.mjs',
  'scripts/pagero-adsense-deploy-scope.mjs',
]);
const FULL_SHA = /^[0-9a-f]{40}$/;

export function canonicalDeployment(payload) {
  const project = payload?.result;
  const deployed = project?.canonical_deployment;
  const metadata = deployed?.deployment_trigger?.metadata;
  if (payload?.success !== true || project?.name !== 'inlet' ||
      project?.production_branch !== 'main' || deployed?.environment !== 'production' ||
      metadata?.branch !== 'main' || !FULL_SHA.test(metadata?.commit_hash || '') ||
      metadata?.commit_dirty === true || deployed?.latest_stage?.status !== 'success' ||
      typeof deployed?.id !== 'string' || !/^[a-zA-Z0-9-]+$/.test(deployed.id)) {
    throw new Error('Canonical production deployment metadata is missing or invalid; no production upload or secret writes allowed.');
  }
  return { sha: metadata.commit_hash, id: deployed.id };
}

export function parseChanges(raw) {
  const parts = raw.split('\0');
  if (parts.pop() !== '' || parts.length % 2 !== 0) throw new Error('Invalid git diff record');
  const changes = [];
  for (let i = 0; i < parts.length; i += 2) {
    if (!/^[AMDTUXB]$/.test(parts[i]) || !parts[i + 1]) throw new Error('Invalid git diff status/path');
    changes.push({ status: parts[i], path: parts[i + 1] });
  }
  return changes;
}

export function chooseScope({ event, requested, changes, headChanges }) {
  if (!['workflow_run', 'workflow_dispatch'].includes(event) ||
      !['standard', 'adsense_only'].includes(requested)) throw new Error('Unknown deployment scope/trigger');
  const hasAdsenseIntent = [...changes, ...headChanges].some(change => ADSENSE_INTENT_FILES.has(change.path));
  const isolated = changes.length > 0 && hasAdsenseIntent &&
    changes.every(change => ['A', 'M'].includes(change.status) && ISOLATED_FILES.has(change.path));
  if (requested === 'adsense_only') {
    if (event !== 'workflow_dispatch') throw new Error('Adsense-only release requires manual dispatch.');
    if (!isolated) throw new Error('Adsense-only release refused: active production-to-target diff is empty or includes unapproved files/statuses.');
    return 'adsense_only';
  }
  if (hasAdsenseIntent) {
    throw new Error('Adsense change detected. Automatic/standard release blocked before production writes. Use the separately reviewed manual adsense_only path.');
  }
  return 'standard';
}

export function validatePublicHtml(path, html) {
  const publisherMeta = /<meta\b(?=[^>]*\bname\s*=\s*["']google-adsense-account["'])[^>]*>/i.test(html);
  const adLoader = /<script\b(?=[^>]*\bsrc\s*=\s*["']https:\/\/pagead2\.googlesyndication\.com\/pagead\/js\/adsbygoogle\.js)/i.test(html);
  const adSlot = /<ins\b[^>]*\bclass\s*=\s*["'][^"']*\badsbygoogle\b/i.test(html);
  if (path === '/embed/' && (publisherMeta || adLoader || adSlot)) throw new Error('Protected embed shell still contains platform advertising tags.');
  if (path === '/' && (!publisherMeta || adLoader || adSlot || !html.includes('c63-assets/index-pagero-main-fix-20260615.js'))) {
    throw new Error('Protected root advertising or frozen home asset changed.');
  }
  if (path === '/life/car/car-inspection-period/' && (!adLoader || !adSlot)) throw new Error('Representative LIFE article lost its existing ads integration.');
}

async function verifyPublic() {
  for (const path of ['/', '/embed/', '/life/car/car-inspection-period/']) {
    const response = await fetch('https://pagero.kr' + path, {
      method: 'GET', redirect: 'error', cache: 'no-store',
      headers: { 'cache-control': 'no-cache, no-store' }, signal: AbortSignal.timeout(20000),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) throw new Error('Unexpected public response for ' + path);
    validatePublicHtml(path, await response.text());
    console.log('Read-only public AdSense check passed: ' + path);
  }
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

async function main() {
  const {
    CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token,
    PAGERO_DEPLOY_TARGET_SHA: target, PAGERO_DEPLOY_REQUESTED_SCOPE: requested,
    PAGERO_EXPECTED_DEPLOYMENT_ID: expectedDeploymentId,
    PAGERO_EXPECTED_DEPLOYMENT_SHA: expectedDeploymentSha,
    GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output,
  } = process.env;
  if (!account || !token || !FULL_SHA.test(target || '') || !output) throw new Error('Release scope guard inputs missing');
  if (git('rev-parse', 'HEAD').trim() !== target) throw new Error('Checked out source is not the approved target');
  if (git('status', '--porcelain', '--untracked-files=no').trim()) throw new Error('Tracked source tree is dirty');
  const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(account) + '/pages/projects/inlet', {
    method: 'GET', headers: { authorization: 'Bearer ' + token }, redirect: 'error',
    signal: AbortSignal.timeout(20000), cache: 'no-store',
  });
  if (!response.ok) throw new Error('Could not read active Cloudflare deployment metadata (HTTP ' + response.status + ')');
  const deployed = canonicalDeployment(await response.json());
  if ((expectedDeploymentId && expectedDeploymentId !== deployed.id) ||
      (expectedDeploymentSha && expectedDeploymentSha !== deployed.sha)) throw new Error('Active production deployment changed during the build.');
  // Compare from the actual active production commit, not the PR base or previous
  // GitHub main. A lagging/rolled-back production deployment must not hide changes.
  git('merge-base', '--is-ancestor', deployed.sha, target);
  const changes = parseChanges(git('diff', '--name-status', '-z', '--no-renames', deployed.sha, target, '--'));
  const headChanges = parseChanges(git('diff', '--name-status', '-z', '--no-renames', target + '^1', target, '--'));
  const scope = chooseScope({ event, requested, changes, headChanges });
  // No file contents, secret values, or deployment payloads are logged.
  console.log(JSON.stringify({ scope, activeSha: deployed.sha, target, changedFiles: changes.length }));
  appendFileSync(output, 'scope=' + scope + '\nbase_sha=' + deployed.sha + '\ndeployment_id=' + deployed.id + '\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const run = process.argv[2] === 'verify-public' ? verifyPublic() : main();
  run.catch(error => {
    console.error('::error::' + String(error.message).split('\n')[0]);
    process.exitCode = 1;
  });
}
