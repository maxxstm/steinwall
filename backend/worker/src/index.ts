// SteinWall backend as one Cloudflare Worker with a D1 database. Routes:
//   POST /checkout         { plan, ref? } -> { url } of a Stripe Checkout page
//   POST /stripe-webhook   creates licenses on purchase, keeps period and status in sync, credits referrals
//   GET  /license          ?session_id=cs_... -> { token, referralCode } for the success page
//   POST /license-refresh  { token } -> { token } with the current period, or 410 when the license has ended
//   GET  /telemetry        -> { totalUsd, installs } for the public counter
//   POST /telemetry        { installId, day, savedUsd } opt-in, one number per install and day
//   GET  /health           { ok, problems } setup check: missing or swapped secrets, never their values
//   POST /license/resend   { email } -> neutral answer; emails the keys of that address (at most every 10 minutes)
//   POST /portal           { token } -> { url } of the Stripe customer portal (payment method, invoices)
//   POST /cancel           { email, kind, reason?, key? } cancel button (§ 312k BGB): ends subscriptions at
//                          period end and confirms in text form by email
import { cancellationMail, type CancelledContract, type Lang, langFor, licenseMail, ownerMail, resendMail, sendEmail } from "./email.ts";
import { importPrivateKey, licenseExpiry, type LicensePayload, newReferralCode, publicKeyFromPrivate, signLicense, verifyLicense } from "./license.ts";
import { stripe, verifyStripeSignature, StripeError } from "./stripe.ts";
import { website, record, founderState, limit, syncNewsletter } from "./website.ts";
import { TERMS_VERSION, contractCopy, PROVIDER } from './legal.ts';

/** The part of Cloudflare's D1 binding this Worker uses. */
export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  meta: { changes: number };
}
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<D1Result>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}
export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

export interface Env {
  DB: D1Database;
  SITE_URL: string;
  /** Allowed browser origin for the website; "*" while there is no own domain. */
  SITE_ORIGIN?: string;
  STRIPE_PRICE_MONTHLY: string;
  STRIPE_PRICE_YEARLY: string;
  STRIPE_PRICE_FOUNDER: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  LICENSE_PRIVATE_JWK: string;
  RESEND_API_KEY: string;
  /** Separate server-side credential for newsletter contact management. Never used for email delivery. */
  RESEND_CONTACTS_API_KEY?: string;
  /** Where cancellations that need a human and other notices go. */
  OWNER_EMAIL?: string;
  /** "on" once Stripe Tax is set up: automatic VAT and VAT ID collection in Checkout. */
  STRIPE_TAX?: string;
  CHECKOUT_ENABLED?: string;
  RESEND_SEGMENT_ID?: string;
  NEWSLETTER_FROM?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ACCESS_OWNER_EMAIL?: string;
  RESEND_WEBHOOK_SECRET?: string;
}

const FOUNDER_LIMIT = 500;
/**
 * Checkout acceptance and immediate access, without requiring an early withdrawal waiver.
 */
const CONSENT_TEXT = (site: string) =>
  `I agree to the German [Terms](${site}/agb.html) (${TERMS_VERSION}). [Privacy](${site}/datenschutz.html). Pro starts immediately; consumers retain their [right of withdrawal](${site}/widerruf.html). · ` +
  `Ich stimme den [AGB](${site}/agb.html) (${TERMS_VERSION}) zu. [Datenschutz](${site}/datenschutz.html). Pro beginnt sofort; das gesetzliche [Widerrufsrecht](${site}/widerruf.html) bleibt bestehen.`;
const REFERRAL_BONUS_DAYS = 14;
const GRACE_MS = 7 * 24 * 3600 * 1000;
const PRICES = { monthly: "STRIPE_PRICE_MONTHLY", yearly: "STRIPE_PRICE_YEARLY", founder: "STRIPE_PRICE_FOUNDER" } as const;
const LICENSE_COLUMNS = "id, plan, status, founder, referral_code, period_end, bonus_days";
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,255}\.[a-z]{2,}$/i;
/** One resent key mail or cancellation mail per address in this window, so the forms cannot spam. */
const MAIL_COOLDOWN_MS = 10 * 60 * 1000;

interface LicenseRow {
  id: string;
  plan: string;
  status: string;
  founder: number;
  referral_code: string;
  period_end: string;
  bonus_days: number;
}

interface Subscription {
  id: string;
  status: string;
  /** Older Stripe API versions; newer ones (2025-03-31 and later) keep it on the items. */
  current_period_end?: number;
  items?: { data?: { current_period_end?: number }[] };
  customer: string;
  metadata?: { plan?: string };
  cancel_at?: number | null;
  ended_at?: number | null;
  cancel_at_period_end?: boolean;
}

function secret(env: Env, name: keyof Env): string {
  const v = env[name];
  if (typeof v !== "string" || !v) throw new Error(`missing secret ${name}`);
  const problem = secretProblem(name, v);
  if (problem) throw new Error(problem);
  return v;
}

/**
 * Catches the usual setup mistakes (swapped Stripe values, a publishable key, a broken JWK paste)
 * with a message that names the fix. Only prefixes are reported, never values.
 */
export function secretProblem(name: keyof Env, value: string | undefined): string | null {
  if (!value) return `${name} is not set`;
  const prefix = /^[a-z]{2,5}_/.exec(value)?.[0] ?? "something else";
  if (name === "STRIPE_SECRET_KEY" && !/^(sk|rk)_/.test(value)) {
    const hint = value.startsWith("whsec_") ? " (this is the webhook signing secret)" : value.startsWith("pk_") ? " (this is the publishable key)" : "";
    return `STRIPE_SECRET_KEY must start with sk_ or rk_, but starts with ${prefix}${hint}`;
  }
  if (name === "STRIPE_WEBHOOK_SECRET" && !value.startsWith("whsec_")) {
    const hint = /^(sk|rk)_/.test(value) ? " (this is the Stripe secret key)" : "";
    return `STRIPE_WEBHOOK_SECRET must start with whsec_, but starts with ${prefix}${hint}`;
  }
  if (name === "RESEND_API_KEY" && !value.startsWith("re_")) return `RESEND_API_KEY must start with re_, but starts with ${prefix}`;
  if (name === "LICENSE_PRIVATE_JWK") {
    try {
      const jwk = JSON.parse(value) as JsonWebKey;
      if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || !jwk.d) return "LICENSE_PRIVATE_JWK is not an Ed25519 private key (paste the whole file)";
    } catch {
      return "LICENSE_PRIVATE_JWK is not valid JSON (paste the whole file)";
    }
  }
  return null;
}

const REQUIRED: (keyof Env)[] = ["SITE_URL", "STRIPE_PRICE_MONTHLY", "STRIPE_PRICE_YEARLY", "STRIPE_PRICE_FOUNDER", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "LICENSE_PRIVATE_JWK", "RESEND_API_KEY"];

/** Setup check without revealing anything: which settings are missing or look wrong. */
async function health(_req: Request, env: Env): Promise<Response> {
  const problems = REQUIRED.map((name) => secretProblem(name, env[name] as string | undefined)).filter((p): p is string => p !== null);
  return json(env, { ok: problems.length === 0, problems });
}

function cors(env: Env): Record<string, string> {
  return {
    "access-control-allow-origin": env.SITE_ORIGIN || "*",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  };
}

function json(env: Env, body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors(env), "content-type": "application/json", "cache-control":"no-store", "x-robots-tag":"noindex", "referrer-policy":"no-referrer", ...extra } });
}

let keys: { jwk: string; value: Promise<{ priv: CryptoKey; pub: CryptoKey }> } | null = null;
function signingKeys(env: Env) {
  const raw = secret(env, "LICENSE_PRIVATE_JWK");
  if (keys?.jwk !== raw) {
    const jwk = JSON.parse(raw) as JsonWebKey;
    keys = { jwk: raw, value: Promise.all([importPrivateKey(jwk), publicKeyFromPrivate(jwk)]).then(([priv, pub]) => ({ priv, pub })) };
  }
  return keys.value;
}

/** A fresh token for a license row (valid until period end plus earned referral days). */
async function tokenFor(env: Env, row: LicenseRow): Promise<string> {
  const payload: LicensePayload = {
    v: 1,
    lid: row.id,
    plan: "pro",
    exp: licenseExpiry(new Date(row.period_end), row.bonus_days).toISOString(),
    founder: Boolean(row.founder),
    ref: row.referral_code,
    iat: new Date().toISOString(),
  };
  return signLicense(payload, (await signingKeys(env)).priv);
}

/** End of the paid period, whichever Stripe API version produced the object. */
function periodEnd(sub: Subscription): string {
  const sec = sub.current_period_end ?? Math.max(0, ...(sub.items?.data ?? []).map((i) => i.current_period_end ?? 0));
  if (!sec) throw new Error(`subscription ${sub.id} has no current_period_end`);
  return new Date(Math.min(sec, sub.cancel_at || sec, sub.ended_at || sec) * 1000).toISOString();
}

async function checkout(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json(env, { error: "POST only" }, 405);
  if (/^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY||'') && env.CHECKOUT_ENABLED !== 'on') return json(env,{error:'checkout awaits launch review'},503);
  if (!await limit(req,env,'checkout',20)) return json(env,{error:'try again later'},429);
  const { plan, ref } = (await req.json().catch(() => ({}))) as { plan?: string; ref?: string };
  if (!plan || !Object.hasOwn(PRICES,plan)) return json(env, { error: "unknown plan" }, 400);
  const reservation=plan==='founder'?crypto.randomUUID():null;
  const expires=Math.floor(Date.now()/1000)+1800;
  if(reservation){
    const claimed=await env.DB.prepare(`insert into founder_reservations(id,expires_at) select ?,? where (select count(*) from licenses where founder=1)+(select count(*) from founder_reservations where state in ('creating','reserved','pending'))<?`).bind(reservation,expires,FOUNDER_LIMIT).run();
    if(!claimed.meta.changes)return json(env,{error:'founder unavailable',state:await founderState(env)},409);
  }
  const site = secret(env, "SITE_URL").replace(/\/+$/, "");
  const referral = typeof ref === "string" && /^SW-[A-Z2-9]{8}$/.test(ref) ? ref : undefined;
  const params = {
    mode: "subscription",
    line_items: [{ price: secret(env, PRICES[plan as keyof typeof PRICES]), quantity: 1 }],
    success_url: `${site}/license.html?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${site}/#pricing`,
    allow_promotion_codes: true,
    client_reference_id: referral,
    metadata: { plan, reservation, terms_version: TERMS_VERSION },
    ...(reservation?{expires_at:expires}:{}),
    subscription_data: { metadata: { plan } },
    consent_collection: { terms_of_service: "required" },
    custom_text: { terms_of_service_acceptance: { message: CONSENT_TEXT(site) } },
    // VAT once Stripe Tax is set up in the dashboard: tax by the buyer's country, VAT ID for businesses
    // (reverse charge). Off until then, because Checkout refuses automatic tax without a registration.
    ...(env.STRIPE_TAX === "on" ? { automatic_tax: { enabled: true }, tax_id_collection: { enabled: true }, billing_address_collection: "auto" } : {}),
  };
  if(reservation)await env.DB.prepare('update founder_reservations set request_json=? where id=?').bind(JSON.stringify(params),reservation).run();
  // Retain uncertain reservations on network failure; reconcile via the same Stripe idempotency key.
  let session:{id:string;url:string};
  try{session=await stripe<{id:string;url:string}>(secret(env,'STRIPE_SECRET_KEY'),'POST','/checkout/sessions',params,reservation||undefined);}
  catch(err){if(reservation&&err instanceof StripeError&&err.status>=400&&err.status<500&&![408,409,429].includes(err.status))await env.DB.prepare("update founder_reservations set state='failed' where id=? and state='creating'").bind(reservation).run();throw err;}
  if(reservation)await env.DB.prepare("update founder_reservations set session_id=?,state='reserved' where id=? and state='creating'").bind(session.id,reservation).run();
  return json(env, { url: session.url });
}

async function stripeWebhook(req: Request, env: Env): Promise<Response> {
  const raw = await req.text();
  if (!(await verifyStripeSignature(raw, req.headers.get("stripe-signature"), secret(env, "STRIPE_WEBHOOK_SECRET")))) {
    return new Response("bad signature", { status: 400 });
  }
  const event = JSON.parse(raw) as { type: string; data: { object: Record<string, unknown> } };

  if (['checkout.session.expired','checkout.session.async_payment_failed'].includes(event.type)) {
    await env.DB.prepare("update founder_reservations set state='expired' where session_id=? and state<>'issued'").bind(event.data.object.id).run();
  }
  if (event.type === "checkout.session.completed" || event.type === 'checkout.session.async_payment_succeeded') {
    const s = event.data.object as { id: string; subscription: string; customer: string; payment_status?:string; invoice?:string; amount_total?:number; currency?:string; client_reference_id?: string; customer_details?: { email?: string; address?: { country?: string } }; metadata?: { plan?: string;reservation?:string;terms_version?:string } };
    if(s.payment_status!=='paid'){
      await env.DB.prepare("update founder_reservations set state='pending' where session_id=? and state<>'issued'").bind(s.id).run();
      return new Response('pending payment');
    }
    const existing=await env.DB.prepare('select id from licenses where checkout_session=?').bind(s.id).first();
    if(existing){
      const saved=await env.DB.prepare('select id,referred_by from licenses where checkout_session=?').bind(s.id).first<{id:string;referred_by:string}>();
      if(s.metadata?.reservation)await env.DB.prepare("update founder_reservations set state='issued',session_id=? where id=?").bind(s.id,s.metadata.reservation).run();
      if(saved?.referred_by&&s.invoice)await rewardReferral(env,s.customer,saved.id,s.invoice,saved.referred_by);
      return new Response('ok');
    }
    if(!s.metadata?.plan||!Object.hasOwn(PRICES,s.metadata.plan))return new Response('unrelated checkout');
    if(s.metadata?.plan==='founder'){
      const hold=await env.DB.prepare("select id from founder_reservations where id=? and state in ('creating','reserved','pending')").bind(s.metadata.reservation||'').first();
      if(!hold)throw Error('paid founder checkout missing reservation; owner review required');
    }
    const sub = await stripe<Subscription>(secret(env, "STRIPE_SECRET_KEY"), "GET", `/subscriptions/${s.subscription}`);
    const plan = s.metadata?.plan ?? "monthly";
    const id = crypto.randomUUID();
    const row: LicenseRow = { id, plan, status: "active", founder: plan === "founder" ? 1 : 0, referral_code: newReferralCode(), period_end: periodEnd(sub), bonus_days: 0 };
    const email = s.customer_details?.email ?? null;
    const lang = langFor(s.customer_details?.address?.country);
    // Stripe may deliver an event twice: the unique checkout_session makes the second insert a no-op.
    const insert = env.DB.prepare(
      `insert or ignore into licenses (id, stripe_customer, stripe_subscription, checkout_session, email, plan, founder, referral_code, referred_by, period_end, lang)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, s.customer, s.subscription, s.id, email, plan, row.founder, row.referral_code, s.client_reference_id ?? null, row.period_end, lang);
    const writes = [insert];
    if (s.metadata?.terms_version === TERMS_VERSION)
      writes.push(env.DB.prepare('insert or ignore into contract_snapshots(license_id,version,copy) select ?,?,? where exists(select 1 from licenses where id=?)').bind(id, TERMS_VERSION, contractCopy(plan,new Date().toISOString(),row.period_end,s.amount_total,s.currency),id));
    const inserted = (await env.DB.batch(writes))[0]!;

    if(inserted.meta.changes===1){
      if(row.founder)await env.DB.prepare("update founder_reservations set state='issued',session_id=? where id=?").bind(s.id,s.metadata?.reservation).run();
      await record(env,'purchase','/','server','none',plan);
    }
    // The key by email, so a closed success page does not lose it. Only for the first delivery of the
    // event, and a mail failure never fails the webhook (Stripe would retry the whole event).
    if (inserted.meta.changes === 1 && email) {
      try {
        await sendEmail(mailEnv(env), licenseMail(lang, email, await tokenFor(env, row), row.referral_code, await storedContract(env,id)));
        await env.DB.prepare("update licenses set key_emailed_at = ? where id = ?").bind(new Date().toISOString(), id).run();
      } catch (err) {
        console.error("license mail delivery failed");
      }
    }

    if (inserted.meta.changes === 1 && s.client_reference_id && s.invoice) await rewardReferral(env,s.customer,id,s.invoice,s.client_reference_id);
  }

  if(event.type==='invoice.paid'){
    const inv=event.data.object as {id:string;customer:string;subscription?:string;charge?:string;parent?:{subscription_details?:{subscription?:string}};billing_reason?:string;amount_paid?:number};
    if((inv.amount_paid||0)>0)await env.DB.prepare('insert or ignore into purchase_payments(invoice,customer,subscription,charge) values (?,?,?,?)').bind(inv.id,inv.customer,inv.subscription||inv.parent?.subscription_details?.subscription||null,inv.charge||null).run();
  }
  if(event.type==='charge.refunded'){
    const charge=event.data.object as {id:string;invoice?:string;payment_intent?:string};
    let invoice=charge.invoice;
    if(!invoice){const payment=await env.DB.prepare('select invoice from purchase_payments where charge=?').bind(charge.id).first<{invoice:string}>();invoice=payment?.invoice;}
    if(!invoice&&charge.payment_intent){
      // Basil and later removed charge.invoice; resolve through Invoice Payments.
      const payments=await stripe<{data:{invoice:string}[]}>(secret(env,'STRIPE_SECRET_KEY'),'GET','/invoice_payments',{payment:{type:'payment_intent',payment_intent:charge.payment_intent}});
      for(const payment of payments.data)await reverseReward(env,payment.invoice);
    }
    if(invoice)await reverseReward(env,invoice);
  }

  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const sub = event.data.object as unknown as Subscription;
    if(event.type==='customer.subscription.updated'&&sub.cancel_at_period_end){
      const saved=await env.DB.prepare('select plan,created_at,period_end from licenses where stripe_subscription=?').bind(sub.id).first<{plan:string;created_at:string;period_end:string}>();
      if(saved?.plan==='yearly'&&new Date()>=addCalendarMonths(new Date(saved.created_at),12)){
        const end=annualCancellationEnd(sub,new Date(),saved.period_end);
        if(!sub.cancel_at||sub.cancel_at>end){
          await stripe(secret(env,'STRIPE_SECRET_KEY'),'POST',`/subscriptions/${sub.id}`,{cancel_at:end,proration_behavior:'none'});
          sub.cancel_at=end;
          if(env.OWNER_EMAIL)await sendEmail(mailEnv(env),ownerMail(env.OWNER_EMAIL,'Annual cancellation: review prepaid refund',`Subscription ${sub.id}\nEffective end: ${new Date(end*1000).toISOString()}\nReview and refund any annual prepayment for time after this end, then confirm the resolution. No refund has been issued automatically.`));
        }
      }
    }
    const status = event.type === "customer.subscription.deleted" || sub.status === "canceled" ? "canceled" : sub.status === "past_due" || sub.status === "unpaid" ? "past_due" : "active";
    await env.DB.prepare("update licenses set status = ?, period_end = ? where stripe_subscription = ?").bind(status, periodEnd(sub), sub.id).run();
  }

  return new Response("ok");
}

async function rewardReferral(env:Env,customer:string,licenseId:string,invoice:string,ref:string){
  // Same billing email is also rejected, even if Stripe allocated another customer ID.
  const buyer=await env.DB.prepare('select email from licenses where id=?').bind(licenseId).first<{email:string}>();
  const owner=await env.DB.prepare("select id,stripe_customer,email from licenses where referral_code=? and status='active' and period_end>?").bind(ref,new Date().toISOString()).first<{id:string;stripe_customer:string;email:string}>();
  if(!owner||owner.stripe_customer===customer||!buyer?.email||owner.email?.toLowerCase()===buyer.email.toLowerCase())return;
  const older=await env.DB.prepare('select id from licenses where id<>? and (stripe_customer=? or lower(email)=lower(?))').bind(licenseId,customer,buyer.email).first();
  if(older)return;
  const refunded=await env.DB.prepare('select invoice from refunded_invoices where invoice=?').bind(invoice).first();
  if(refunded)return;
  await env.DB.batch([
    env.DB.prepare('insert or ignore into referral_rewards(customer,referred_license,referrer_id,invoice,days) values (?,?,?,?,?)').bind(customer,licenseId,owner.id,invoice,REFERRAL_BONUS_DAYS),
    env.DB.prepare('update licenses set bonus_days=bonus_days+? where id=? and changes()=1').bind(REFERRAL_BONUS_DAYS,owner.id)
  ]);
}
async function reverseReward(env:Env,invoice:string){
  const recorded=await env.DB.prepare('insert or ignore into refunded_invoices(invoice,at) values (?,?)').bind(invoice,new Date().toISOString()).run();
  await env.DB.prepare('update purchase_payments set refunded=1 where invoice=?').bind(invoice).run();
  await env.DB.batch([
    env.DB.prepare('update licenses set bonus_days=max(0,bonus_days-coalesce((select days from referral_rewards where invoice=? and revoked_at is null),0)) where id=(select referrer_id from referral_rewards where invoice=? and revoked_at is null)').bind(invoice,invoice),
    env.DB.prepare('update referral_rewards set revoked_at=? where invoice=? and revoked_at is null').bind(new Date().toISOString(),invoice)
  ]);
  if(recorded.meta.changes)await record(env,'refund');
}

// The session id is only known to the buyer's browser (Stripe redirects there). The webhook may
// arrive a moment later: the success page retries on 202.
async function license(req: Request, env: Env): Promise<Response> {
  const sessionId = new URL(req.url).searchParams.get("session_id") ?? "";
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return json(env, { error: "invalid session" }, 400);
  const row = await env.DB.prepare(`select ${LICENSE_COLUMNS} from licenses where checkout_session = ?`).bind(sessionId).first<LicenseRow>();
  if (!row) return json(env, { pending: true }, 202);
  return json(env, { token: await tokenFor(env, row), referralCode: row.referral_code });
}

async function licenseRefresh(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json(env, { error: "POST only" }, 405);
  const { token } = (await req.json().catch(() => ({}))) as { token?: string };
  const payload = token ? await verifyLicense(token, (await signingKeys(env)).pub) : null;
  if (!payload) return json(env, { error: "invalid token" }, 400);
  const row = await env.DB.prepare(`select ${LICENSE_COLUMNS} from licenses where id = ?`).bind(payload.lid).first<LicenseRow>();
  if (!row) return json(env, { error: "unknown license" }, 410);
  const ends = licenseExpiry(new Date(row.period_end), row.bonus_days).getTime();
  if (row.status === "canceled" && ends + GRACE_MS < Date.now()) return json(env, { error: "license ended" }, 410);
  return json(env, { token: await tokenFor(env, row) });
}


function mailEnv(env: Env) {
  return { RESEND_API_KEY: secret(env, "RESEND_API_KEY"), OWNER_EMAIL: env.OWNER_EMAIL };
}

async function storedContract(env: Env, id: string): Promise<string> {
  return (await env.DB.prepare('select copy from contract_snapshots where license_id=?').bind(id).first<{copy:string}>())?.copy || '';
}

const recent = (iso: string | null | undefined, now = Date.now()) => !!iso && now - new Date(iso).getTime() < MAIL_COOLDOWN_MS;

async function jsonBody<T>(req: Request): Promise<Partial<T>> {
  return (await req.json().catch(() => ({}))) as Partial<T>;
}

// The answer never says whether the address has a license, so the form cannot be used to probe.
async function licenseResend(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json(env, { error: "POST only" }, 405);
  const { email } = await jsonBody<{ email: string }>(req);
  if (typeof email !== "string" || !EMAIL.test(email.trim())) return json(env, { error: "invalid email" }, 400);
  const address = email.trim();
  const neutral = json(env, { ok: true, message: "If this address has an active SteinWall Pro license, the key is on its way." });
  const { results } = await env.DB.prepare(`select ${LICENSE_COLUMNS}, lang, last_resend_at from licenses where lower(email) = lower(?) and status <> 'canceled'`)
    .bind(address)
    .all<LicenseRow & { lang: Lang | null; last_resend_at: string | null }>();
  if (!results.length || results.some((r) => recent(r.last_resend_at))) return neutral;
  const tokens = await Promise.all(results.map((r) => tokenFor(env, r)));
  const copies = (await Promise.all(results.map(r => storedContract(env,r.id)))).filter(Boolean);
  await sendEmail(mailEnv(env), resendMail(results[0]!.lang ?? "en", address, tokens, copies));
  const now = new Date().toISOString();
  await env.DB.batch(results.map((r) => env.DB.prepare("update licenses set last_resend_at = ? where id = ?").bind(now, r.id)));
  return neutral;
}

async function portal(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json(env, { error: "POST only" }, 405);
  const { token } = await jsonBody<{ token: string }>(req);
  const payload = typeof token === "string" ? await verifyLicense(token, (await signingKeys(env)).pub) : null;
  if (!payload) return json(env, { error: "invalid license key" }, 400);
  const row = await env.DB.prepare("select stripe_customer from licenses where id = ?").bind(payload.lid).first<{ stripe_customer: string | null }>();
  if (!row?.stripe_customer) return json(env, { error: "unknown license" }, 404);
  const session = await stripe<{ url: string }>(secret(env, "STRIPE_SECRET_KEY"), "POST", "/billing_portal/sessions", {
    customer: row.stripe_customer,
    return_url: secret(env, "SITE_URL").replace(/\/+$/, ""),
  });
  return json(env, { url: session.url });
}

interface CancelRow {
  id: string;
  plan: string;
  stripe_subscription: string | null;
  lang: Lang | null;
  email: string | null;
  created_at: string;
}

function addCalendarMonths(date: Date, months: number): Date {
  const result = new Date(date);
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth()+months);
  const last = new Date(Date.UTC(result.getUTCFullYear(),result.getUTCMonth()+1,0)).getUTCDate();
  result.setUTCDate(Math.min(date.getUTCDate(),last));
  return result;
}

function annualCancellationEnd(sub: Subscription, now: Date, savedEnd?: string): number {
  const candidates=[addCalendarMonths(now,1).getTime(),Date.parse(periodEnd(sub)),savedEnd?Date.parse(savedEnd):0].filter(t=>t>now.getTime());
  return Math.floor(Math.min(...candidates)/1000);
}

/**
 * Cancel button (§ 312k BGB): no login, identified by email (plus the license key if the subscription
 * runs under another address). Ends every active subscription at the end of its paid period and
 * always confirms receipt by email. Unmatched or extraordinary cancellations go to the owner.
 */
async function cancel(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json(env, { error: "POST only" }, 405);
  const body = await jsonBody<{ email: string; kind: string; reason: string; key: string; when: string; date: string }>(req);
  if (typeof body.email !== "string" || !EMAIL.test(body.email.trim())) return json(env, { error: "invalid email" }, 400);
  const email = body.email.trim();
  const kind = body.kind === "extraordinary" ? "extraordinary" : "ordinary";
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 1000) : "";
  const receivedAt = new Date();
  const requestedDate = body.when === 'date' && typeof body.date === 'string' ? body.date : '';
  if (body.when === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate) || !Number.isFinite(Date.parse(requestedDate))))
    return json(env,{error:'invalid requested date'},400);

  const { results } = await env.DB.prepare("select id, plan, stripe_subscription, lang, email, created_at from licenses where lower(email) = lower(?) and status <> 'canceled'").bind(email).all<CancelRow>();
  const rows = [...results];
  const keyPayload = typeof body.key === "string" && body.key.trim() ? await verifyLicense(body.key, (await signingKeys(env)).pub) : null;
  if (keyPayload && !rows.some((r) => r.id === keyPayload.lid)) {
    const byKey = await env.DB.prepare("select id, plan, stripe_subscription, lang, email, created_at from licenses where id = ? and status <> 'canceled'").bind(keyPayload.lid).first<CancelRow>();
    if (byKey) rows.push(byKey);
  }

  const contracts: CancelledContract[] = [];
  const failures: string[] = [];
  for (const r of rows) {
    if (!r.stripe_subscription) continue;
    try {
      const afterInitialYear = r.plan === 'yearly' && receivedAt >= addCalendarMonths(new Date(r.created_at),12);
      let end=0;
      if(afterInitialYear){
        const current=await stripe<Subscription>(secret(env,'STRIPE_SECRET_KEY'),'GET',`/subscriptions/${r.stripe_subscription}`);
        end=annualCancellationEnd(current,receivedAt);
        if(requestedDate&&Date.parse(requestedDate+'T23:59:59Z')>end*1000)end=Math.floor(Date.parse(requestedDate+'T23:59:59Z')/1000);
      }
      const sub = await stripe<Subscription>(secret(env, "STRIPE_SECRET_KEY"), "POST", `/subscriptions/${r.stripe_subscription}`, end ? {cancel_at:end,proration_behavior:'none'} : { cancel_at_period_end: true });
      if(end)sub.cancel_at=end;
      contracts.push({ plan: r.plan, endsAt: end?new Date(end*1000).toISOString():periodEnd(sub), ...(requestedDate&&!end||kind==='extraordinary'?{reviewRequired:true}:{}) });
      if(end)await env.DB.prepare('update licenses set period_end=? where id=?').bind(periodEnd(sub),r.id).run();
    } catch (err) {
      failures.push(`${r.stripe_subscription}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const previous = await env.DB.prepare("select received_at from cancellations where lower(email) = lower(?) order by received_at desc limit 1").bind(email).first<{ received_at: string }>();
  await env.DB.prepare("insert into cancellations (received_at, email, kind, reason, matched) values (?, ?, ?, ?, ?)")
    .bind(receivedAt.toISOString(), email, kind, [reason,requestedDate ? 'Gewünschtes Vertragsende: '+requestedDate : ''].filter(Boolean).join('\n') || null, contracts.length)
    .run();

  const lang: Lang = rows[0]?.lang ?? (req.headers.get("accept-language")?.toLowerCase().startsWith("de") ? "de" : "en");
  try {
    // The confirmation goes to the address that was entered, so the real customer always learns about it.
    if (!recent(previous?.received_at, receivedAt.getTime()) || contracts.length) await sendEmail(mailEnv(env), cancellationMail(lang, email, receivedAt, kind, contracts, [reason,requestedDate?'Gewünschtes Vertragsende: '+requestedDate:''].filter(Boolean).join('\n') || undefined));
    if (env.OWNER_EMAIL && (!contracts.length || kind === "extraordinary" || failures.length || requestedDate || rows.some(r=>r.plan==='yearly'))) {
      const text = `Cancellation received ${receivedAt.toISOString()}\nEmail: ${email}\nType: ${kind}\nReason: ${reason || "-"}\nRequested end: ${requestedDate||'earliest permitted'}\nScheduled end: ${contracts.map((c) => `${c.plan} until ${c.endsAt}`).join(", ") || "none"}\nStripe errors: ${failures.join("; ") || "none"}\nReview a requested date/extraordinary termination and refund any annual prepayment for time after the effective end. Portal cancellations also require this review.`;
      await sendEmail(mailEnv(env), ownerMail(env.OWNER_EMAIL, contracts.length ? `Cancellation (${kind})` : "Cancellation without matching subscription", text));
    }
  } catch (err) {
    console.error("cancellation mail delivery failed");
  }
  return json(env, { ok: true, receivedAt: receivedAt.toISOString(), kind, contracts, requestedDate });
}

interface WithdrawalRow { id:string; name:string; email:string; contract:string; received_at:string; confirmation_emailed_at:string|null; owner_emailed_at:string|null; }
async function deliverWithdrawal(env: Env, row: WithdrawalRow): Promise<boolean> {
  const text = `Eingangsbestätigung Ihres Widerrufs / Withdrawal receipt\nReferenz: ${row.id}\nEingegangen: ${row.received_at} (UTC)\nName: ${row.name}\nBestätigungsadresse: ${row.email}\nVertrag: ${row.contract}\n\nErklärung: Hiermit widerrufe ich den oben bezeichneten Vertrag.\n\nIhre Erklärung ist eingegangen. Wir prüfen die Zuordnung und veranlassen die Rückabwicklung eines wirksamen Widerrufs. Rückzahlungen erfolgen unverzüglich, spätestens innerhalb von 14 Tagen nach Eingang, über das ursprüngliche Zahlungsmittel. Diese Eingangsbestätigung entscheidet nicht über die Wirksamkeit und schränkt gesetzliche Rechte nicht ein.\n\n${PROVIDER}`;
  let confirmed = !!row.confirmation_emailed_at;
  if (!confirmed)try {
    await sendEmail(mailEnv(env),{to:row.email,subject:'Eingangsbestätigung Ihres Widerrufs – SteinWall',text});
    await env.DB.prepare('update withdrawals set confirmation_emailed_at=? where id=?').bind(new Date().toISOString(),row.id).run();
    confirmed=true;
  } catch { /* Persisted; the scheduled reconciliation retries delivery. */ }
  if (!row.owner_emailed_at && env.OWNER_EMAIL)try {
    await sendEmail(mailEnv(env),ownerMail(env.OWNER_EMAIL,'Widerruf: Rückabwicklung prüfen',text+'\n\nAction: identify the contract, assess withdrawal, stop applicable billing, refund a valid withdrawal within 14 days, and confirm the resolution. Do not treat this receipt as an automatic refund.'));
    await env.DB.prepare('update withdrawals set owner_emailed_at=? where id=?').bind(new Date().toISOString(),row.id).run();
  } catch { /* Retried independently of the customer's confirmation. */ }
  return confirmed;
}
async function withdraw(req: Request, env: Env): Promise<Response> {
  if(req.method!=='POST')return json(env,{error:'POST only'},405);
  if(!await limit(req,env,'withdrawal',60))return json(env,{error:'try again later or email hello@steinwall.dev'},429);
  const b=await jsonBody<{name:string;email:string;contract:string;confirm:boolean;id:string}>(req);
  if(b.confirm!==true||typeof b.name!=='string'||!b.name.trim()||b.name.length>200||typeof b.email!=='string'||!EMAIL.test(b.email.trim())||typeof b.contract!=='string'||!b.contract.trim()||b.contract.length>600)
    return json(env,{error:'name, email, contract and confirmation required'},400);
  const id=typeof b.id==='string'&&/^[a-f0-9-]{36}$/i.test(b.id)?b.id:crypto.randomUUID();
  await env.DB.prepare('insert or ignore into withdrawals(id,name,email,contract,received_at) values (?,?,?,?,?)').bind(id,b.name.trim(),b.email.trim(),b.contract.trim(),new Date().toISOString()).run();
  const row=(await env.DB.prepare('select * from withdrawals where id=?').bind(id).first<WithdrawalRow>())!;
  if(row.email!==b.email.trim()||row.name!==b.name.trim()||row.contract!==b.contract.trim())return json(env,{error:'request identifier already used'},409);
  return json(env,{ok:true,id,receivedAt:row.received_at,confirmationEmailSent:await deliverWithdrawal(env,row)});
}

const ROUTES: Record<string, (req: Request, env: Env) => Promise<Response>> = {
  "/checkout": checkout,
  "/stripe-webhook": stripeWebhook,
  "/license": license,
  "/license-refresh": licenseRefresh,
  "/license/resend": licenseResend,
  "/portal": portal,
  "/cancel": cancel,
  "/withdraw": withdraw,
  "/health": health,
};

export async function handle(req: Request, env: Env): Promise<Response> {
  const path=new URL(req.url).pathname.replace(/\/+$/, '');
  const route = ROUTES[path];
  if (req.method === "OPTIONS") return new Response(null, { headers: cors(env) });
  try {
    if(Number(req.headers.get('content-length')||0)>65536 || req.method==='POST'&&(await req.clone().arrayBuffer()).byteLength>65536)return json(env,{error:'request too large'},413);
    if(req.method==='POST'&&!['/stripe-webhook','/resend-webhook'].includes(path)){
      const origin=req.headers.get('origin');
      if(origin&&env.SITE_ORIGIN&&origin!==env.SITE_ORIGIN)return json(env,{error:'origin not allowed'},403);
    }
    const web=await website(req,env);if(web)return web;
    if(!route)return json(env,{error:'not found'},404);
    return await route(req, env);
  } catch (err) {
    // Logged for `wrangler tail` and kept for the daily self-check; a 500 also makes Stripe retry the webhook later.
    // Never log request bodies, license tokens, email addresses or provider error payloads.
    const message = 'request failed; inspect service configuration and retry';
    await env.DB.prepare("insert into errors (at, route, message) values (?, ?, ?)").bind(new Date().toISOString(), new URL(req.url).pathname, message).run().catch(() => {});
    return json(env, { error: "internal error" }, 500);
  }
}

const DAY_MS = 24 * 3600 * 1000;

/**
 * Daily self-check (cron): settings, the Stripe key and prices, and the errors of the last 24 hours.
 * Emails the owner only when something is wrong; returns the problems found.
 */
export async function selfCheck(env: Env, now = Date.now()): Promise<string[]> {
  await reconcileWebsite(env).catch(()=>{});
  const problems = REQUIRED.map((name) => secretProblem(name, env[name] as string | undefined)).filter((p): p is string => p !== null);
  if (!problems.some((p) => p.startsWith("STRIPE_SECRET_KEY"))) {
    for (const plan of Object.keys(PRICES) as (keyof typeof PRICES)[]) {
      try {
        const price = await stripe<{ active: boolean }>(secret(env, "STRIPE_SECRET_KEY"), "GET", `/prices/${secret(env, PRICES[plan])}`);
        if (!price.active) problems.push(`Stripe price for ${plan} is inactive`);
      } catch (err) {
        problems.push(`Stripe check for ${plan} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  const since = new Date(now - DAY_MS).toISOString();
  const { results: errors } = await env.DB.prepare("select at, route, message from errors where at >= ? order by at desc limit 20").bind(since).all<{ at: string; route: string; message: string }>();
  if (errors.length) problems.push(`${errors.length} error(s) in the last 24 hours:\n${errors.map((e) => `  ${e.at} ${e.route}: ${e.message}`).join("\n")}`);
  await env.DB.prepare("delete from errors where at < ?").bind(new Date(now - 30 * DAY_MS).toISOString()).run();
  if (problems.length && env.OWNER_EMAIL && !problems.some((p) => p.startsWith("RESEND_API_KEY"))) {
    await sendEmail(mailEnv(env), ownerMail(env.OWNER_EMAIL, "Daily self-check found problems", `${problems.join("\n\n")}\n\nDetails: https://api.steinwall.dev/health and \`npx wrangler tail\` in backend/worker.`));
  }
  return problems;
}

export default {
  fetch: handle,
  async scheduled(event: {cron?:string}, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    ctx.waitUntil(event.cron==='0 6 * * *'?selfCheck(env):reconcileWebsite(env));
  },
};

export async function reconcileWebsite(env:Env){
  const receipts=await env.DB.prepare('select * from withdrawals where confirmation_emailed_at is null or owner_emailed_at is null limit 20').all<WithdrawalRow>();
  for(const row of receipts.results)await deliverWithdrawal(env,row);
  const undelivered=await env.DB.prepare("select id,plan,status,founder,referral_code,period_end,bonus_days,email,lang from licenses where email is not null and key_emailed_at is null and status='active' limit 10").all<LicenseRow&{email:string;lang:Lang}>();
  for(const row of undelivered.results){
    try{await sendEmail(mailEnv(env),licenseMail(row.lang||'en',row.email,await tokenFor(env,row),row.referral_code,await storedContract(env,row.id)));await env.DB.prepare('update licenses set key_emailed_at=? where id=?').bind(new Date().toISOString(),row.id).run();}catch{/* Retried on the next reconciliation; recovery remains available. */}
  }
  const {results}=await env.DB.prepare("select id,session_id,request_json,created_at from founder_reservations where state in ('creating','reserved')").all<{id:string;session_id:string|null;request_json:string|null;created_at:string}>();
  for(const hold of results){
    let id=hold.session_id;
    if(!id&&hold.request_json){
      // Never replay an uncertain create beyond Stripe's 24-hour idempotency retention.
      if(Date.now()-Date.parse(hold.created_at)>23*3600000)continue;
      try{const s=await stripe<{id:string}>(secret(env,'STRIPE_SECRET_KEY'),'POST','/checkout/sessions',JSON.parse(hold.request_json),hold.id);id=s.id;await env.DB.prepare("update founder_reservations set session_id=?,state='reserved' where id=? and state='creating'").bind(id,hold.id).run();}
      catch(err){if(err instanceof StripeError&&err.status>=400&&err.status<500&&![408,409,429].includes(err.status))await env.DB.prepare("update founder_reservations set state='failed' where id=? and state='creating'").bind(hold.id).run();continue;}
    }
    if(!id)continue;
    const s=await stripe<{status:string;payment_status:string}>(secret(env,'STRIPE_SECRET_KEY'),'GET','/checkout/sessions/'+id);
    if(s.status==='expired')await env.DB.prepare("update founder_reservations set state='expired' where id=? and state<>'issued'").bind(hold.id).run();
  }
  const pending=await env.DB.prepare("select email,state from newsletter where state<>'pending' and contact_synced=0 limit 20").all<{email:string;state:string}>();
  for(const row of pending.results)await syncNewsletter(env,row.email,row.state);
  await env.DB.prepare('delete from rate_limits where expires<?').bind(Date.now()).run();
}
