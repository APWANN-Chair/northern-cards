import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ALWAYS_INCLUDE_EMAIL, extractAccessEmails } from '../src/officers.js';

// The board API checks sign-ins against the same list (worker/src/officers.js).
export { ALWAYS_INCLUDE_EMAIL, extractAccessEmails };

export function buildAccessPolicyPayload(emails, opts = {}) {
  const name = opts.name || 'APWA Northern Nevada Board Officers';
  const precedence = Number.isInteger(opts.precedence) ? opts.precedence : 1;
  return {
    name,
    decision: 'allow',
    precedence,
    include: emails.map((email) => ({ email: { email } })),
    exclude: [],
    require: [],
  };
}

export async function cfApi(fetchImpl, token, url, opts = {}) {
  const res = await fetchImpl(url, {
    ...opts,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok && data?.success !== false, status: res.status, data };
}

export async function resolveAppAndPolicy({ fetchImpl, token, accountId, aud, appId, policyId }) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/access`;
  if (appId && policyId) {
    return { appId, policyId, reusable: false, policyName: null };
  }

  const appsRes = await cfApi(fetchImpl, token, `${base}/apps`);
  if (!appsRes.ok) {
    throw new Error(`Could not list Cloudflare Access apps: ${appsRes.data?.errors?.[0]?.message || `HTTP ${appsRes.status}`}`);
  }
  const apps = Array.isArray(appsRes.data?.result) ? appsRes.data.result : [];
  const app = apps.find((a) => (appId && a.id === appId) || (aud && a.aud === aud) || /apwa\s*nn\s*board/i.test(String(a.name || '')));
  if (!app) {
    throw new Error(`Could not find Cloudflare Access app (aud=${aud || 'unset'})`);
  }

  let policies = Array.isArray(app.policies) ? app.policies : [];
  if (policies.length === 0) {
    const polRes = await cfApi(fetchImpl, token, `${base}/apps/${encodeURIComponent(app.id)}/policies`);
    if (polRes.ok && Array.isArray(polRes.data?.result)) {
      policies = polRes.data.result;
    }
  }
  const allowPolicies = policies.filter((p) => String(p.decision || '').toLowerCase() === 'allow');
  const target = (policyId && policies.find((p) => p.id === policyId))
    || allowPolicies.find((p) => /apwa|board|officer/i.test(String(p.name || '')))
    || allowPolicies[0];

  if (!target) {
    throw new Error(`No Allow policy attached to Access app "${app.name}" (${app.id})`);
  }

  return {
    appId: app.id,
    policyId: target.id,
    reusable: Boolean(target.reusable),
    policyName: target.name || null,
  };
}

export async function syncAccessPolicy(options = {}) {
  const officersPath = options.officersPath
    || path.resolve(import.meta.dirname, '..', '..', 'officers.yml');
  const yamlText = fs.readFileSync(officersPath, 'utf8');
  const emails = extractAccessEmails(yamlText);
  const payload = buildAccessPolicyPayload(emails, options);

  if (options.dryRun) {
    return { dryRun: true, emails, payload };
  }

  const env = options.env || process.env;
  const token = env.CLOUDFLARE_API_TOKEN;
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const appId = env.ACCESS_APP_ID;
  const policyId = env.ACCESS_POLICY_ID;
  const aud = options.aud || env.ACCESS_AUD;

  if (!token || !accountId || ((!appId || !policyId) && !aud)) {
    throw new Error('Missing CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, and either ACCESS_APP_ID+ACCESS_POLICY_ID or ACCESS_AUD');
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const resolved = await resolveAppAndPolicy({ fetchImpl, token, accountId, aud, appId, policyId });
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/access`;

  const updateBody = {
    ...payload,
    name: resolved.policyName || payload.name,
  };
  if (resolved.reusable) {
    delete updateBody.precedence;
  }

  const primaryUrl = resolved.reusable
    ? `${base}/policies/${encodeURIComponent(resolved.policyId)}`
    : `${base}/apps/${encodeURIComponent(resolved.appId)}/policies/${encodeURIComponent(resolved.policyId)}`;

  let res = await cfApi(fetchImpl, token, primaryUrl, {
    method: 'PUT',
    body: JSON.stringify(updateBody),
  });

  // Fallback between reusable and app-scoped endpoint if Cloudflare classifies the policy differently
  if (!res.ok && !resolved.reusable && (res.status === 400 || res.status === 404)) {
    const reusableBody = { ...updateBody };
    delete reusableBody.precedence;
    res = await cfApi(fetchImpl, token, `${base}/policies/${encodeURIComponent(resolved.policyId)}`, {
      method: 'PUT',
      body: JSON.stringify(reusableBody),
    });
  }

  if (!res.ok) {
    const msg = res.data?.errors?.[0]?.message || `HTTP ${res.status}`;
    throw new Error(`Cloudflare Access policy sync failed: ${msg}`);
  }
  return { dryRun: false, emails, payload: updateBody, resolved, result: res.data.result };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const dryRun = process.argv.includes('--dry-run');
  const idx = process.argv.indexOf('--officers');
  const officersPath = idx > 0 ? path.resolve(process.argv[idx + 1]) : undefined;
  const out = await syncAccessPolicy({ dryRun, officersPath });
  console.log(JSON.stringify(out, null, 2));
}
