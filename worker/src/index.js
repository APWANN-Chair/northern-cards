import { handleBoardApi } from './board-api.js';
import { handleBoardCalendar } from './board-calendar.js';
import { handlePdhLookup, handlePdhPdf, handlePdhRequest } from './pdh.js';
import { RosterLock } from './roster-lock.js';
import { runRunbookCrons, tellChair } from './runbook.js';
import { createEmailer } from './gmail.js';
import { fileLogos } from './logo-library.js';
import { handlePublicSlides } from './slides.js';
import { handlePublicSpeak } from './speakers.js';
import { backUp } from './backup.js';
import { copyEmails } from './email-copies.js';
import { fileInvoices } from './invoice.js';
import { handlePublicLogoImage, handlePublicSponsorLogoOriginal, handlePublicSponsorLogoGet, handlePublicSponsorLogoPost } from './sponsor-loop.js';
import { handleSquareWebhook, reconcileSquare } from './square.js';
import { runNightlyStats } from './stats.js';
import { jsonResponse } from './utils.js';
import { JOBS } from './site.js';

export { RosterLock };

function withDefaultDeps(env, deps = {}) {
  if (deps.sendEmail !== undefined) return deps;
  return { ...deps, sendEmail: createEmailer(env, deps) };
}

const LATE_MS = 3 * 3600e3;   // the update from Square runs hourly; one missed hour mends itself

/** Answers 503 when the hourly update from Square has not finished lately, so the daily check (.github/workflows/watch.yml) notices. */
async function health(env, deps = {}) {
  const base = { service: 'apwa-nn-api', env: env?.SQUARE_ENV || 'production' };
  if (!env?.APWA_KV) return jsonResponse({ ok: true, ...base });
  const last = await env.APWA_KV.get('reconcile:last', 'json').catch(() => null);
  const ok = (deps.nowMs ?? Date.now()) - Date.parse(last?.at || '') < LATE_MS;   // false when there is no date
  return jsonResponse({ ok, ...base, squareAt: last?.at || '' }, ok ? 200 : 503);
}

async function proxyJobs(request, env, deps = {}) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  }
  const reqUrl = new URL(request.url);
  if (reqUrl.pathname === '/jobs') {
    return new Response(null, {
      status: 301,
      headers: { Location: `/jobs/${reqUrl.search}` },
    });
  }
  const origin = String(env?.JOBS_ORIGIN || JOBS).replace(/\/+$/, '');
  const suffix = reqUrl.pathname.replace(/^\/jobs/, '') || '/';
  const targetUrl = `${origin}${suffix}${reqUrl.search}`;
  const fetchImpl = deps.fetchImpl || globalThis.fetch;

  const upstream = await fetchImpl(targetUrl, {
    method: request.method,
    headers: {
      Accept: request.headers.get('Accept') || '*/*',
    },
  });

  const headers = new Headers(upstream.headers);
  headers.delete('set-cookie');
  // Another repository's page on this address: the sandbox keeps its scripts away from an officer's board sign-in.
  if (/html/i.test(headers.get('Content-Type') || '')) {
    headers.set('Content-Security-Policy', 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-top-navigation allow-downloads');
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

export function createHandler(deps = {}) {
  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      const path = url.pathname;
      const effectiveDeps = withDefaultDeps(env, deps);

      if (path === '/api/health' && request.method === 'GET') {
        return health(env, deps);
      }

      if (path === '/api/webhooks/square') {
        return handleSquareWebhook(request, env, ctx, effectiveDeps);
      }

      if (path === '/api/public/pdh') {
        return handlePdhRequest(request, env, effectiveDeps);
      }

      if (path === '/api/public/pdh/lookup') {
        return handlePdhLookup(request, env, effectiveDeps);
      }

      if (path === '/api/public/pdh/pdf') {
        return handlePdhPdf(request, env, effectiveDeps);
      }

      if (path === '/api/public/speak') {
        return handlePublicSpeak(request, env, effectiveDeps);
      }

      if (path.startsWith('/api/public/board-calendar/')) {
        return handleBoardCalendar(request, env, effectiveDeps);
      }

      if (path === '/api/public/slides' || path.startsWith('/api/public/slides/')) {
        return handlePublicSlides(request, env, effectiveDeps);
      }

      if (path.startsWith('/api/public/logos/') && (request.method === 'GET' || request.method === 'HEAD')) {
        return handlePublicLogoImage(request, env);
      }

      if (path === '/api/public/sponsor/logo/original' && request.method === 'POST') {
        return handlePublicSponsorLogoOriginal(request, env, effectiveDeps);
      }

      if (path === '/api/public/sponsor/logo') {
        if (request.method === 'GET') {
          return handlePublicSponsorLogoGet(request, env, effectiveDeps);
        }
        if (request.method === 'POST') {
          return handlePublicSponsorLogoPost(request, env, effectiveDeps);
        }
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
      }

      if (path.startsWith('/api/board/')) {
        return handleBoardApi(request, env, ctx, effectiveDeps);
      }

      if (path === '/jobs' || path.startsWith('/jobs/')) {
        return proxyJobs(request, env, effectiveDeps);
      }

      return jsonResponse({ ok: false, error: 'Not found' }, 404);
    },

    async scheduled(event, env, ctx) {
      const now = event?.scheduledTime ? new Date(event.scheduledTime) : new Date();
      const cron = String(event?.cron || '');
      const effectiveDeps = withDefaultDeps(env, deps);
      const tasks = [];

      if (cron.startsWith('15 ') || (!cron && env?.SQUARE_TOKEN)) {
        tasks.push(
          reconcileSquare(env, effectiveDeps).catch(async (err) => {
            console.error('Scheduled Square reconciliation failed:', err?.message || err);
            // One missed hour mends itself; six in a row need someone to look.
            const last = await env?.APWA_KV?.get('reconcile:last', 'json').catch(() => null);
            if (last?.at && now.getTime() - Date.parse(last.at) > 6 * 3600e3) {
              await tellChair(env, effectiveDeps, 'The hourly update from Square', now, 'Registrations and sponsor payments may be out of date until it runs again. It keeps trying every hour. The board:');
            }
            throw err;
          }),
        );
      }
      if (cron.startsWith('15 ')) {
        tasks.push(
          fileInvoices(env, effectiveDeps).catch((err) => {
            console.error('Filing invoices in Drive failed:', err?.message || err);
          }),
          copyEmails(env, effectiveDeps).catch((err) => {
            console.error('Copying emails to Drive failed:', err?.message || err);
          }),
          backUp(env, effectiveDeps, now).catch((err) => {
            console.error('The website backup failed:', err?.message || err);
          }),
        );
      }
      if (!cron.startsWith('15 ')) {
        tasks.push(
          runRunbookCrons(now, env, effectiveDeps).catch((err) => {
            console.error('Scheduled runbook crons failed:', err?.message || err);
            throw err;
          }),
        );
      }

      if (!cron.startsWith('15 ')) {
        tasks.push(
          runNightlyStats(now, env, effectiveDeps).catch((err) => {
            console.error('Nightly stats refresh failed:', err?.message || err);
          }),
        );
      }

      // One that fails does not cut the others short: the Worker is stopped once this settles.
      let work = Promise.allSettled(tasks).then((all) => {
        const bad = all.find((r) => r.status === 'rejected');
        if (bad) throw bad.reason;
      });
      if (cron.startsWith('15 ')) {
        // Last, because a large original is the heaviest thing this hour.
        const logos = () => fileLogos(env, effectiveDeps).catch((err) => {
          console.error('Copying a sponsor logo to Drive failed:', err?.message || err);
        });
        work = work.then(logos, async (err) => { await logos(); throw err; });
      }
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(work);
      } else {
        await work;
      }
    },
  };
}

export default createHandler();
