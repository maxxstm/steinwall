import type { Env } from './index.ts';
export const SAVINGS_VERSION = 'savings-2026-10-22';
const NEWS_VERSION = 'newsletter-2026-10-22', DAY = 86400000;
export const digest = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))), b => b.toString(16).padStart(2, '0')).join('');
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
async function body(req:Request):Promise<Record<string,unknown>>{try{const value=await req.json();return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};}catch{return {};}}
async function consentAudit(env: Env, email: string, action: string, version: string) { await env.DB.prepare('insert into newsletter_consents(email,action,version,at) values (?,?,?,?)').bind(email, action, version, new Date().toISOString()).run(); }
async function providerWebhook(req: Request, env: Env) {
    if (req.method !== 'POST' || !env.RESEND_WEBHOOK_SECRET)
        return response(env, { error: 'unavailable' }, 503);
    const id = req.headers.get('svix-id'), ts = req.headers.get('svix-timestamp'), signatures = req.headers.get('svix-signature');
    if (!id || !ts || !signatures || Math.abs(Date.now() / 1000 - Number(ts)) > 300)
        return response(env, { error: 'invalid signature' }, 400);
    const raw = await req.text();
    const secret = Uint8Array.from(atob(env.RESEND_WEBHOOK_SECRET.replace(/^whsec_/, '')), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    let valid = false;
    for (const sig of signatures.split(' ')) {
        const [v, s] = sig.split(',');
        if (v !== 'v1' || !s)
            continue;
        try {
            valid = await crypto.subtle.verify('HMAC', key, Uint8Array.from(atob(s), c => c.charCodeAt(0)), new TextEncoder().encode(id + '.' + ts + '.' + raw)) || valid;
        }
        catch { }
    }
    if (!valid)
        return response(env, { error: 'invalid signature' }, 400);
    const event = JSON.parse(raw) as {
        type: string;
        created_at: string;
        data: {
            email?: string;
            unsubscribed?: boolean;
        };
    };
    // Provider unsubscribe always wins over duplicate confirmations. Event IDs deduplicate retries.
    if (event.type === 'contact.updated' && event.data.unsubscribed === true && event.data.email) {
        const email = event.data.email.toLowerCase();
        const row = await env.DB.prepare('select version,confirmed_at from newsletter where email=?').bind(email).first<{
            version: string;
            confirmed_at: string;
        }>();
        if (row && Date.parse(event.created_at) >= Date.parse(row.confirmed_at || '1970-01-01')) {
            // A delayed event may follow a concurrent provider write. Reconcile suppression again.
            const change = await env.DB.prepare("update newsletter set state='unsubscribed',unsubscribed_at=?,contact_synced=0 where email=? and state<>'unsubscribed'").bind(event.created_at, email).run();
            if (change.meta.changes) {
                await consentAudit(env, email, 'unsubscribed', row.version);
                await env.DB.prepare("insert into newsletter_events(day,kind) values (?,'unsubscribed')").bind(event.created_at.slice(0, 10)).run();
                await record(env, 'newsletter_unsubscribed');
            }
        }
    }
    await env.DB.prepare('insert or ignore into provider_events(id,at) values (?,?)').bind(id, new Date().toISOString()).run();
    return response(env, { ok: true });
}
export function response(env: Env, data: unknown, status = 200) { return Response.json(data, { status, headers: { 'access-control-allow-origin': env.SITE_ORIGIN || env.SITE_URL.replace(/\/$/, ''), 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } }); }
export async function limit(req: Request, env: Env, kind: string, max = 20) { const ip = req.headers.get('cf-connecting-ip') || 'local'; const hour = Math.floor(Date.now() / 3600000), bucket = await digest(kind + ':' + hour + ':' + ip); const r = await env.DB.prepare('insert into rate_limits(bucket,n,expires) values (?,1,?) on conflict(bucket) do update set n=n+1 returning n').bind(bucket, Date.now() + 7200000).first<{
    n: number;
}>(); return (r?.n || 0) <= max; }
export async function record(env: Env, event: string, page = '/', source = 'server', tool = 'none', method = 'none') { await env.DB.prepare(`insert into analytics_daily(day,event,page,source,tool,method,n) values (?,?,?,?,?,?,1) on conflict(day,event,page,source,tool,method) do update set n=n+1`).bind(new Date().toISOString().slice(0, 10), event, page, source, tool, method).run(); }
export async function founderState(env: Env) { const r = await env.DB.prepare(`select (select count(*) from licenses where founder=1) issued,(select count(*) from founder_reservations where state in ('creating','reserved','pending')) held`).first<{
    issued: number;
    held: number;
}>(); if (!r)
    throw Error('missing inventory'); return r.issued >= 500 ? 'sold_out' : r.issued + r.held >= 500 ? 'reserved' : r.issued >= 450 ? 'almost_gone' : 'available'; }
async function savings(req: Request, env: Env, path: string) {
    if (req.method === 'GET' && path === '/telemetry') {
        const r = await env.DB.prepare(`select (select sum(usd) from savings_seed)+coalesce((select sum(t.saved_usd) from telemetry_daily t join savings_consents c on c.install_id=t.install_id where t.day>(select max(through_day) from savings_seed)),0) total`).first<{
            total: number;
        }>();
        if (!r || r.total === null)
            throw Error('missing savings seed');
        return response(env, { totalUsd: Math.round(r.total * 100) / 100 });
    }
    if (req.method !== 'POST')
        return response(env, { error: 'POST required' }, 405);
    const b = await body(req);
    if (typeof b.installId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(b.installId) || typeof b.secret !== 'string' || !/^[a-f0-9]{64}$/.test(b.secret))
        return response(env, { error: 'invalid credentials' }, 400);
    const id = b.installId.toLowerCase(), hash = await digest(b.secret);
    const consent = await env.DB.prepare('select * from savings_consents where install_id=?').bind(id).first<{
        secret_hash: string;
        revoked_at: string | null;
    }>();
    if (path === '/telemetry/consent') {
        if (b.version !== SAVINGS_VERSION || b.accept !== true || typeof b.consentedAt !== 'string' || !Number.isFinite(Date.parse(b.consentedAt)) || Date.parse(b.consentedAt) > Date.now() + 60000)
            return response(env, { error: 'explicit consent required' }, 400);
        if (consent && consent.secret_hash !== hash)
            return response(env, { error: 'forbidden' }, 403);
        await env.DB.prepare(`insert into savings_consents(install_id,secret_hash,version,consented_at) values (?,?,?,?) on conflict(install_id) do update set version=excluded.version,consented_at=excluded.consented_at,revoked_at=null where secret_hash=excluded.secret_hash`).bind(id, hash, SAVINGS_VERSION, b.consentedAt).run();
        return response(env, { ok: true });
    }
    if (!consent || consent.secret_hash !== hash)
        return response(env, { error: 'forbidden' }, 403);
    if (path === '/telemetry/delete') {
        await env.DB.batch([env.DB.prepare('delete from telemetry_daily where install_id=?').bind(id), env.DB.prepare('update savings_consents set revoked_at=? where install_id=?').bind(new Date().toISOString(), id)]);
        return response(env, { ok: true });
    }
    if (path === '/telemetry/revoke') {
        await env.DB.prepare('update savings_consents set revoked_at=? where install_id=?').bind(new Date().toISOString(), id).run();
        return response(env, { ok: true });
    }
    if (consent.revoked_at)
        return response(env, { error: 'consent revoked' }, 403);
    if (typeof b.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.day) || !Number.isFinite(Date.parse(b.day + 'T00:00:00Z')) || new Date(b.day + 'T00:00:00Z').toISOString().slice(0, 10) !== b.day || typeof b.savedUsd !== 'number' || !Number.isFinite(b.savedUsd) || b.savedUsd < 0 || b.savedUsd > 1000)
        return response(env, { error: 'invalid report' }, 400);
    const age = (Date.now() - Date.parse(b.day + 'T00:00:00Z')) / DAY;
    const seed = await env.DB.prepare('select max(through_day) cutoff from savings_seed').first<{
        cutoff: string;
    }>();
    if (age < 0 || age > 8)
        return response(env, { error: 'report outside window' }, 400);
    if (seed && b.day <= seed.cutoff)
        return response(env, { ok: true, includedInSeed: true });
    await env.DB.prepare(`insert into telemetry_daily(install_id,day,saved_usd) values (?,?,?) on conflict(install_id,day) do update set saved_usd=excluded.saved_usd,received_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`).bind(id, b.day, Math.round(b.savedUsd * 100) / 100).run();
    return response(env, { ok: true });
}
async function resend(env: Env, path: string, body: unknown, method = 'POST', key?: string) { const apiKey=path.startsWith('/contacts')?(env.RESEND_CONTACTS_API_KEY||env.RESEND_API_KEY):env.RESEND_API_KEY; const r = await fetch('https://api.resend.com' + path, { method, headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) }, body: JSON.stringify(body) }); if (!r.ok)
    throw Object.assign(new Error('newsletter provider unavailable'),{status:r.status}); return r.json(); }
export async function syncNewsletter(env: Env, email: string, state: string,attempt=0) {
 const current=await env.DB.prepare('select state from newsletter where email=?').bind(email).first<{state:string}>();
 if(!current||current.state==='pending')return;
 state=current.state;
 if (!env.RESEND_SEGMENT_ID)
    throw Error('newsletter segment missing'); if (state === 'confirmed') {
    try{await resend(env, '/contacts', { email, unsubscribed: false, segments: [{id:env.RESEND_SEGMENT_ID}] });}
    catch(err){
      if((err as {status?:number}).status!==409)throw err;
      await resend(env,'/contacts/'+encodeURIComponent(email),{unsubscribed:false},'PATCH');
      await resend(env,'/contacts/'+encodeURIComponent(email)+'/segments/'+encodeURIComponent(env.RESEND_SEGMENT_ID),{});
    }
}
else {
    await resend(env, '/contacts/' + encodeURIComponent(email), { unsubscribed: true }, 'PATCH');
}
 const latest=await env.DB.prepare('select state from newsletter where email=?').bind(email).first<{state:string}>();
 if(latest?.state!==state){
   await env.DB.prepare('update newsletter set contact_synced=0 where email=?').bind(email).run();
   if(attempt<3&&latest)await syncNewsletter(env,email,latest.state,attempt+1);
   return;
 }
 await env.DB.prepare('update newsletter set contact_synced=1 where email=? and state=?').bind(email, state).run(); }
async function newsletter(req: Request, env: Env, path: string) {
    if (req.method !== 'POST')
        return response(env, { error: 'POST required' }, 405);
    if (!env.RESEND_SEGMENT_ID || !env.NEWSLETTER_FROM)
        return response(env, { error: 'newsletter unavailable' }, 503);
    if (!await limit(req, env, 'newsletter', 12))
        return response(env, { error: 'try later' }, 429);
    const b = await body(req), now = new Date().toISOString();
    if (path === '/newsletter/subscribe') {
        if (typeof b.email !== 'string' || b.email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i.test(b.email) || b.consent !== true || b.version !== NEWS_VERSION)
            return response(env, { error: 'email and explicit consent required' }, 400);
        const email = b.email.trim().toLowerCase();
        const neutral = () => response(env, { ok: true, message: 'If confirmation is needed, an email is on its way. Please check your inbox.' });
        const old = await env.DB.prepare('select state,requested_at from newsletter where email=?').bind(email).first<{
            state: string;
            requested_at: string;
        }>();
        if (old && (old.state === 'confirmed' || Date.now() - Date.parse(old.requested_at) < 600000))
            return neutral();
        const t = token(), hash = await digest(t);
        const claimed = await env.DB.prepare(`insert into newsletter(email,version,requested_at,confirm_hash,confirm_expires) values (?,?,?,?,?) on conflict(email) do update set state='pending',version=excluded.version,requested_at=excluded.requested_at,confirm_hash=excluded.confirm_hash,confirm_expires=excluded.confirm_expires,contact_synced=0 where state<>'confirmed' and requested_at<?`).bind(email, NEWS_VERSION, now, hash, Date.now() + 48 * 3600000, new Date(Date.now() - 600000).toISOString()).run();
        if (!claimed.meta.changes)
            return neutral();
        await consentAudit(env, email, 'requested', NEWS_VERSION);
        const link = env.SITE_URL.replace(/\/$/, '') + '/newsletter/?confirm=' + t;
        try {
            await resend(env, '/emails', { from: env.NEWSLETTER_FROM, to: [email], subject: 'Confirm your SteinWall updates', text: `You requested SteinWall product updates, practical tips and occasional offers. Confirm within 48 hours:\n${link}\n\nIf you did not request this, ignore this email. No marketing is enabled until you confirm.`, html: `<p>You requested SteinWall product updates, practical tips and occasional offers.</p><p><a href="${link}">Confirm my subscription</a> (expires in 48 hours).</p><p>If this was not you, ignore this email. You are not subscribed.</p>` }, 'POST', 'newsletter-' + hash);
        }
        catch (err) {
            await env.DB.prepare('update newsletter set requested_at=? where email=? and confirm_hash=?').bind('1970-01-01T00:00:00Z', email, hash).run();
            throw err;
        }
        return neutral();
    }
    if (typeof b.token !== 'string' || !/^[a-f0-9]{64}$/.test(b.token))
        return response(env, { error: 'invalid link' }, 400);
    const hash = await digest(b.token);
    if (path === '/newsletter/confirm') {
        const row = await env.DB.prepare('select email,state,confirm_expires,contact_synced from newsletter where confirm_hash=?').bind(hash).first<{
            email: string;
            state: string;
            confirm_expires: number;
            contact_synced: number;
        }>();
        if (!row || row.confirm_expires < Date.now() || row.state === 'unsubscribed')
            return response(env, { error: 'expired or invalid confirmation' }, 400);
        if (row.state === 'pending') {
            const u = token();
            const change = await env.DB.prepare(`update newsletter set state='confirmed',confirmed_at=?,unsubscribe_hash=? where email=? and state='pending'`).bind(now, await digest(u), row.email).run();
            if (change.meta.changes) {
                await consentAudit(env, row.email, 'confirmed', NEWS_VERSION);
                await env.DB.prepare("insert into newsletter_events(day,kind) values (?,'confirmed')").bind(now.slice(0, 10)).run();
                await record(env, 'newsletter_confirmed');
            }
        }
        // Replaying a completed confirmation must never opt the contact back in at the provider.
        if (row.state === 'pending' || !row.contact_synced)
            await syncNewsletter(env, row.email, 'confirmed');
        return response(env, { ok: true, message: 'You are subscribed. Every marketing email includes an unsubscribe link.' });
    }
    if (path === '/newsletter/unsubscribe') {
        const row = await env.DB.prepare('select email,state from newsletter where unsubscribe_hash=?').bind(hash).first<{
            email: string;
            state: string;
        }>();
        if (!row)
            return response(env, { error: 'invalid link' }, 400);
        const change = await env.DB.prepare("update newsletter set state='unsubscribed',unsubscribed_at=?,contact_synced=0 where email=? and state<>'unsubscribed'").bind(now, row.email).run();
        if (change.meta.changes) {
            await consentAudit(env, row.email, 'unsubscribed', NEWS_VERSION);
            await env.DB.prepare("insert into newsletter_events(day,kind) values (?,'unsubscribed')").bind(now.slice(0, 10)).run();
            await record(env, 'newsletter_unsubscribed');
        }
        await syncNewsletter(env, row.email, 'unsubscribed');
        return response(env, { ok: true, message: 'You are unsubscribed from SteinWall marketing emails.' });
    }
    return response(env, { error: 'not found' }, 404);
}
export async function ownerAllowed(req: Request, env: Env) { try {
    if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !env.ACCESS_OWNER_EMAIL)
        return false;
    const raw = req.headers.get('cf-access-jwt-assertion');
    if (!raw)
        return false;
    const parts = raw.split('.');
    if (parts.length !== 3)
        return false;
    const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), c => c.charCodeAt(0));
    const h = JSON.parse(new TextDecoder().decode(bytes(parts[0]!))), p = JSON.parse(new TextDecoder().decode(bytes(parts[1]!)));
    const issuer = 'https://' + env.ACCESS_TEAM_DOMAIN;
    if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN) || h.alg !== 'RS256' || p.iss !== issuer || !Array.isArray(p.aud) || !p.aud.includes(env.ACCESS_AUD) || p.email?.toLowerCase() !== env.ACCESS_OWNER_EMAIL.toLowerCase() || typeof p.exp !== 'number' || p.exp * 1000 <= Date.now() || !Number.isFinite(p.exp) || typeof p.iat !== 'number' || p.iat * 1000 > Date.now() + 60000 || p.nbf && p.nbf * 1000 > Date.now())
        return false;
    const r = await fetch(issuer + '/cdn-cgi/access/certs');
    if (!r.ok)
        return false;
    const certs = await r.json() as {
        keys: (JsonWebKey & {
            kid: string;
        })[];
    };
    const jwk = certs.keys.find(k => k.kid === h.kid);
    if (!jwk)
        return false;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, bytes(parts[2]!), new TextEncoder().encode(parts[0] + '.' + parts[1]));
}
catch {
    return false;
} }
async function stats(req: Request, env: Env) { if (!await ownerAllowed(req, env))
    return response(env, { error: 'owner access required' }, 403); const days = Number(new URL(req.url).searchParams.get('days') || 30); if (![7, 30, 90].includes(days))
    return response(env, { error: 'invalid period' }, 400); const since = new Date(Date.now() - (days - 1) * DAY).toISOString().slice(0, 10); const all = async (sql: string) => (await env.DB.prepare(sql).bind(since).all()).results; const counts = await env.DB.prepare(`select (select count(*) from licenses where created_at>=?) purchases_in_period,count(*) lifetime_purchases,sum(plan='founder') lifetime_founder_memberships,sum(status='active' and period_end>?) active_paid_subscriptions from licenses`).bind(since, new Date().toISOString()).first(); const totals = await env.DB.prepare('select (select sum(usd) from savings_seed)+coalesce((select sum(saved_usd) from telemetry_daily where day>(select max(through_day) from savings_seed)),0) total, (select count(*) from savings_consents where revoked_at is null) contributors').first<{
    total: number;
    contributors: number;
}>(); const news = await env.DB.prepare("select sum(state='confirmed') confirmed, sum(contact_synced=0 and state<>'pending') sync_pending from newsletter").first(); return response(env, { days, metrics: { ...counts, ...news, savings_usd: totals?.total ?? null, contributors: totals?.contributors ?? null }, pages: await all("select page,sum(n) views from analytics_daily where day>=? and event in ('page_view','install_view') group by page order by views desc"), sources: await all("select source,sum(n) views from analytics_daily where day>=? and event in ('page_view','install_view') group by source"), actions: await all('select event,tool,method,sum(n) count from analytics_daily where day>=? group by event,tool,method') }); }
export async function website(req: Request, env: Env): Promise<Response | null> { const path = new URL(req.url).pathname.replace(/\/$/, ''); if (path === '/resend-webhook')
    return providerWebhook(req, env); if (path.startsWith('/telemetry'))
    return savings(req, env, path); if (path === '/founder')
    return response(env, { state: await founderState(env) }); if (path.startsWith('/newsletter/'))
    return newsletter(req, env, path); if (path === '/admin/stats')
    return stats(req, env); if (path === '/events') {
    if (req.method !== 'POST')
        return response(env, { error: 'POST only' }, 405);
    if (!await limit(req, env, 'events', 120))
        return response(env, { error: 'rate limited' }, 429);
    const b = await body(req);
    const events = ['page_view', 'install_view', 'install_tool', 'install_method', 'listing_open', 'copy_commands', 'copy_prompt', 'demo_start', 'checkout_start'];
    const sources = ['direct', 'google', 'bing', 'ai', 'github', 'other'];
    const tools = ['none', 'claude', 'codex-full', 'codex-lite'];
    const methods = ['none', 'terminal', 'agent', 'instructions', 'listing', 'monthly', 'yearly', 'founder', '0', '1', '2'];
    if (Object.keys(b).some(k => !['event', 'page', 'source', 'tool', 'method'].includes(k)) || !events.includes(String(b.event)) || !sources.includes(String(b.source)) || !tools.includes(String(b.tool)) || !methods.includes(String(b.method)) || typeof b.page !== 'string' || !/^\/(?:[a-z0-9-]+\/)*$/.test(b.page) || b.page.length > 120 || b.page.startsWith('/admin'))
        return response(env, { error: 'invalid event' }, 400);
    await record(env, String(b.event), b.page, String(b.source), String(b.tool), String(b.method));
    return response(env, { ok: true });
} return null; }
