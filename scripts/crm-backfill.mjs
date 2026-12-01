#!/usr/bin/env node
/**
 * One-off back-fill: sends "player.signup" to the Garish Games CRM for every
 * account that already exists, dated to when the account was created.
 *
 * Accounts are Durable Objects keyed by a hash of the email, so the Worker has
 * no list of them. This script asks the Cloudflare API for the ids of every
 * AccountObject, then hands them to the Worker's admin route 100 at a time;
 * the Worker reads each account and sends the batch to the CRM. No email
 * address ever passes through this script.
 *
 * Safe to run twice: every event carries the idempotency key
 * "signup:<account id>", the same one live sign-ups use, so the CRM ignores
 * repeats.
 *
 * Needs (as environment variables):
 *   CLOUDFLARE_API_TOKEN   a token with "Workers Scripts: Read" on the account
 *   CLOUDFLARE_ACCOUNT_ID  the Cloudflare account id
 *   ADMIN_KEY              the same value as the Worker's ADMIN_KEY secret
 * Optional:
 *   APP_URL                default https://smuggled.garish.us
 *   WORKER_NAME            default smuggled-phrases
 *   ACCOUNTS_NAMESPACE_ID  skip the namespace lookup
 *
 *   node scripts/crm-backfill.mjs --dry-run   # count accounts, send nothing
 *   node scripts/crm-backfill.mjs
 */
const BATCH = 100;
const dryRun = process.argv.includes('--dry-run');
const env = (name, fallback) => process.env[name] || fallback;
const need = (name) => {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing ${name}. See the comment at the top of this file.`);
    process.exit(1);
  }
  return value;
};

const token = need('CLOUDFLARE_API_TOKEN');
const accountId = need('CLOUDFLARE_ACCOUNT_ID');
const adminKey = dryRun ? '' : need('ADMIN_KEY');
const appUrl = env('APP_URL', 'https://smuggled.garish.us').replace(/\/$/, '');
const workerName = env('WORKER_NAME', 'smuggled-phrases');
const api = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/durable_objects/namespaces`;

async function cloudflare(url) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.success) throw new Error(`Cloudflare API ${res.status}: ${JSON.stringify(data?.errors ?? data)}`);
  return data;
}

async function namespaceId() {
  const given = process.env.ACCOUNTS_NAMESPACE_ID;
  if (given) return given;
  const { result } = await cloudflare(`${api}?per_page=100`);
  const found = result.find((ns) => ns.script === workerName && ns.class === 'AccountObject');
  if (!found) throw new Error(`No AccountObject namespace found for the Worker "${workerName}". Set ACCOUNTS_NAMESPACE_ID.`);
  return found.id;
}

async function accountObjectIds(ns) {
  const ids = [];
  let cursor = '';
  do {
    const data = await cloudflare(`${api}/${ns}/objects?limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const object of data.result) if (object.hasStoredData !== false) ids.push(object.id);
    cursor = data.result_info?.cursor ?? '';
  } while (cursor);
  return ids;
}

const ids = await accountObjectIds(await namespaceId());
console.log(`${ids.length} account objects found.`);
if (dryRun) {
  console.log('Dry run: nothing sent.');
  process.exit(0);
}

const total = { sent: 0, skipped: 0, created: 0, duplicates: 0, failedBatches: 0 };
for (let i = 0; i < ids.length; i += BATCH) {
  const batch = ids.slice(i, i + BATCH);
  const res = await fetch(`${appUrl}/api/admin/crm-backfill`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: batch }),
  });
  const reply = await res.json().catch(() => null);
  if (!res.ok || !reply?.ok) {
    total.failedBatches += 1;
    console.error(`Batch ${i / BATCH + 1} failed: HTTP ${res.status} ${JSON.stringify(reply)}`);
    continue;
  }
  total.sent += reply.sent;
  total.skipped += reply.skipped;
  total.created += reply.created;
  total.duplicates += reply.duplicates;
  console.log(`Batch ${i / BATCH + 1}: ${reply.sent} sent, ${reply.skipped} skipped (never signed in).`);
}
console.log(`Done. ${total.sent} sent (${total.created} new contacts, ${total.duplicates} already known), ${total.skipped} skipped, ${total.failedBatches} failed batches.`);
process.exit(total.failedBatches ? 1 : 0);
