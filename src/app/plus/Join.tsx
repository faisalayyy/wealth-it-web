'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useLenis } from '@/animation/SmoothScroll';
import { plus } from '@/lib/site';
import { PlusMark } from '@/components/PlusMark';
import { plansFor, type Plan } from './prices';
import { useWhere, whereNow } from './where';
import s from './plus.module.css';

/**
 * Starting, buying and managing Wealthit+ on wealthit.app, the only place it is sold (the app's A643),
 * in a dialog that opens from the page's buttons (`openPlus`). The site has no sign-in, so the server
 * (A644) finds the account by its email and a 6-digit code, and the code opens a 30-minute key that
 * reaches only the account's plan.
 *
 * The key is kept for this tab only (Faisal, 27 Nov: typing the email again shows the plan rather than
 * sending another code), on Security's five conditions: one sessionStorage entry, never a cookie,
 * localStorage or a web address; tied to the email the server returned, and used only when the typed
 * email matches it (any other email drops it and asks for a code); stored with its expiry and dropped
 * once that passes or on any 401; and "Use another email" forgets it. The privacy policy's "This
 * website" paragraph says so. Safepay's checkout is a full page change in the same tab, so the key is
 * still there when the person comes back: "See your plan" and the same email have the server ask
 * Safepay again, with no new code. Showing a plan before any code is never done: anyone could look
 * up someone else's.
 */

export type Intent = { kind: 'trial' } | { kind: 'buy'; plan: Plan } | { kind: 'manage' };
type Held = {
  active: boolean;
  plan: Plan | 'trial' | null;
  source: string | null;
  until: number | null;
  renews: boolean;
  trialUsed: boolean;
};
type Step = 'email' | 'code' | 'plan' | 'started' | 'going' | 'pay' | 'paid' | 'left';

const EVENT = 'wealthit:plus';
/** Opens the dialog for a trial, a plan or the account's plan. */
export function openPlus(intent: Intent) {
  window.dispatchEvent(new CustomEvent<Intent>(EVENT, { detail: intent }));
}

/** This tab's key: one sessionStorage entry, with the email it belongs to and when it ends (ms). */
const STORE = 'wealthit-plus-key';
const LIFE = 1800;
type Saved = { token: string; email: string; until: number };
const norm = (e: string) => e.trim().toLowerCase();
function readSaved(): Saved | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(STORE) ?? 'null') as Saved | null;
    if (v && typeof v.token === 'string' && typeof v.email === 'string' && typeof v.until === 'number' && v.until > Date.now()) return v;
    sessionStorage.removeItem(STORE);
  } catch {}
  return null;
}
function writeSaved(v: Saved | null) {
  try {
    if (v) sessionStorage.setItem(STORE, JSON.stringify(v));
    else sessionStorage.removeItem(STORE);
  } catch {}
}

const day = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const sentence = (t: string) => (/[.?]$/.test(t) ? t : `${t}.`);
const OOPS = 'Something went wrong. Try again in a moment.';

class Refused extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The server's own words where they fit the site's (its `detail`), ours where they don't. */
function words(status: number, path: string, detail: unknown): string {
  if (status === 404) return 'Wealthit+ isn’t open yet. Try again soon.';
  if (status === 409 && path.endsWith('/trial')) return `This account has already had its ${plus.trialDays} days of ${plus.name}.`;
  if (status === 422) return path.endsWith('/verify') ? 'Enter the 6-digit code from the email.' : 'Enter the email address of your Wealthit account.';
  if (typeof detail === 'string' && detail) return sentence(detail);
  return OOPS;
}

/** Paddle's checkout (A720): its script, loaded once, the first time someone pays in US
 *  dollars. The server gives the public client-side token and price; Paddle carries our checkout's
 *  reference back on the transaction, and the server reads what happened from Paddle itself. */
type PaddleEvent = { name?: string; data?: { transaction_id?: string; currency_code?: string; totals?: { subtotal?: number; tax?: number; total?: number } } };
type PaddleJs = {
  Environment: { set(env: string): void };
  Initialize(o: { token: string; eventCallback: (e: PaddleEvent) => void }): void;
  Checkout: { open(o: object): void; close(): void };
};
let paddleReady: Promise<PaddleJs> | null = null;
function paddleJs(env: string, token: string, onEvent: (e: PaddleEvent) => void): Promise<PaddleJs> {
  paddleReady ??= new Promise<PaddleJs>((ok, no) => {
    const tag = document.createElement('script');
    tag.src = 'https://cdn.paddle.com/paddle/v2/paddle.js';
    tag.async = true;
    tag.onload = () => {
      const P = (window as unknown as { Paddle?: PaddleJs }).Paddle;
      if (!P) return no(new Error('paddle'));
      if (env === 'sandbox') P.Environment.set('sandbox');
      P.Initialize({ token, eventCallback: onEvent });
      ok(P);
    };
    tag.onerror = () => {
      paddleReady = null;
      no(new Error('paddle'));
    };
    document.head.appendChild(tag);
  });
  return paddleReady;
}

export function Join({ api }: { api: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lenis = useLenis();
  const [intent, setIntent] = useState<Intent>({ kind: 'trial' });
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [held, setHeld] = useState<Held | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stopping, setStopping] = useState(false);
  /** The 30-minute key for this tab, with its email and expiry (mirrored in sessionStorage). */
  const key = useRef<Saved | null>(null);
  /** Back from Safepay: after the code, the server asks Safepay again. */
  const back = useRef(false);
  const where = useWhere();
  const PLANS = plansFor(where);
  /** Who took (or is taking) the payment, for the words around it. */
  const [via, setVia] = useState<'Safepay' | 'Paddle'>('Safepay');
  /** The transaction Paddle's checkout said it made; null while none. */
  const paddleDone = useRef<string | null>(null);
  /** paying from outside Pakistan, in this dialog (A720): the plan, what Paddle says it will charge, and
   *  the form waiting for its place to be drawn */
  const [payPlan, setPayPlan] = useState<Plan>('month');
  const [totals, setTotals] = useState<{ subtotal?: number; tax?: number; total?: number; currency: string } | null>(null);
  const pendingOpen = useRef<(() => void) | null>(null);

  /** The key, if it is still in time; an expired one is forgotten. */
  const live = () => {
    if (key.current && key.current.until <= Date.now()) forget();
    return key.current;
  };
  function forget() {
    key.current = null;
    writeSaved(null);
    setHeld(null);
  }

  // A key this tab already has (a reload, or back from Safepay).
  useEffect(() => {
    key.current = readSaved();
  }, []);

  const show = () => {
    if (!dialog.current?.open) dialog.current?.showModal();
    lenis?.stop();
  };

  // The page's buttons open it at the email; the same email as this tab's key skips the code.
  useEffect(() => {
    const on = (e: Event) => {
      const next = (e as CustomEvent<Intent>).detail;
      setIntent(next);
      setError('');
      setStopping(false);
      setStep('email');
      show();
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  });

  // Back from Safepay's page (`?paid=…` or `?cancelled=…`): say so, and take the reference out of
  // the address bar.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (!q.has('paid') && !q.has('cancelled')) return;
    back.current = q.has('paid');
    setIntent({ kind: 'manage' });
    setStep(q.has('paid') ? 'paid' : 'left');
    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    show();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => dialog.current?.close();

  async function call<T>(path: string, body?: object, method = 'POST'): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${api}${path}`, {
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(key.current ? { Authorization: `Bearer ${key.current.token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'omit',
        cache: 'no-store',
      });
    } catch {
      throw new Refused(0, 'Wealthit’s server can’t be reached just now. Try again in a moment.');
    }
    if (res.status === 202 || res.status === 204) return undefined as T;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Refused(res.status, words(res.status, path, (data as { detail?: unknown }).detail));
    return data as T;
  }

  /** Runs one request, showing what went wrong; an expired key goes back to the email. */
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      const r = e instanceof Refused ? e : new Refused(0, OOPS);
      if (r.status === 401 && key.current) {
        forget();
        setStep('email');
      }
      setError(r.message);
    } finally {
      setBusy(false);
    }
  }

  /** What was asked for, once the account is known. */
  function act(next: Intent, now?: Held) {
    run(async () => {
      const h = now ?? (await call<Held>('/v1/plus/web/me', undefined, 'GET'));
      setHeld(h);
      if (next.kind === 'trial' && !h.active && !h.trialUsed) {
        setHeld(await call<Held>('/v1/plus/web/trial'));
        setStep('started');
        return;
      }
      if (next.kind === 'buy' && forSale(h).includes(next.plan) && (await whereNow()) === 'world') {
        await payAbroad(next.plan);
        return;
      }
      if (next.kind === 'buy' && forSale(h).includes(next.plan)) {
        setVia('Safepay');
        setStep('going');
        const { url } = await call<{ url: string }>('/v1/plus/web/checkout', { plan: next.plan });
        if (!/^https:\/\//.test(url)) throw new Refused(0, OOPS);
        window.location.assign(url);
        return;
      }
      setStep('plan');
      if (next.kind === 'trial' && h.trialUsed && !h.active) setError(`This account has already had its ${plus.trialDays} days of ${plus.name}.`);
    });
  }

  /** Paddle's checkout opens over the page; the dialog steps aside, since a modal dialog makes
   *  everything else unreachable, and comes back with what happened. */
  async function payAbroad(plan: Plan) {
    setVia('Paddle');
    setStep('going');
    const o = await call<{ env: string; clientToken: string; priceId: string; ref: string; email: string }>('/v1/plus/web/paddle', { plan });
    let P: PaddleJs;
    try {
      P = await paddleJs(o.env, o.clientToken, e => paddleEvent.current(e));
    } catch {
      throw new Refused(0, 'Paddle’s checkout can’t be reached just now. Try again in a moment.');
    }
    paddleDone.current = null;
    setTotals(null);
    setPayPlan(plan);
    // Paddle's form opens inside this dialog, under our own summary, once its place is drawn
    pendingOpen.current = () => P.Checkout.open({
      items: [{ priceId: o.priceId, quantity: 1 }],
      customer: { email: o.email },
      customData: { wealthit_ref: o.ref },
      settings: {
        displayMode: 'inline', frameTarget: 'paddle-frame', frameInitialHeight: 420,
        frameStyle: 'width: 100%; min-width: 280px; background-color: transparent; border: none;',
        variant: 'one-page', theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
        locale: 'en', allowLogout: false, showAddDiscounts: false,
      },
    });
    setStep('pay');
  }

  const onPaddle = (e: PaddleEvent) => {
    // what Paddle will charge, tax included, for our own summary above its form
    if ((e.name === 'checkout.loaded' || e.name === 'checkout.updated') && e.data?.totals) {
      setTotals({ ...e.data.totals, currency: e.data.currency_code ?? 'USD' });
    }
    if (e.name !== 'checkout.completed') return;
    const txn = e.data?.transaction_id ?? '';
    paddleReady?.then(P => P.Checkout.close());
    setIntent({ kind: 'manage' });
    setStep('paid');
    run(async () => setHeld(await call<Held>('/v1/plus/web/paddle/check', { transactionId: txn || null })));
  };
  /* the form goes into its place in this dialog only once that place is on the page */
  useEffect(() => {
    if (step !== 'pay' || !pendingOpen.current) return;
    const open = pendingOpen.current;
    pendingOpen.current = null;
    open();
  }, [step]);
  const paddleEvent = useRef(onPaddle);
  paddleEvent.current = onPaddle;

  const ask = (e?: FormEvent) => {
    e?.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError('Enter the email address of your Wealthit account.');
    const k = live();
    if (k && k.email === norm(email)) {
      if (!back.current) return act(intent);
      return run(async () => {
        const h = await call<Held>('/v1/plus/web/check');
        back.current = false;
        act(intent, h);
      });
    }
    if (k) forget();
    run(async () => {
      await call('/v1/plus/web/code', { email: email.trim() });
      setCode('');
      setStep('code');
    });
  };

  const verify = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) return setError('Enter the 6-digit code from the email.');
    run(async () => {
      const out = await call<{ token: string; expiresIn?: number; email: string; plus: Held }>('/v1/plus/web/verify', { email: email.trim(), code });
      const life = Math.min(out.expiresIn && out.expiresIn > 0 ? out.expiresIn : LIFE, LIFE);
      key.current = { token: out.token, email: norm(out.email || email), until: Date.now() + life * 1000 };
      writeSaved(key.current);
      setEmail(out.email);
      const h = back.current ? await call<Held>('/v1/plus/web/check') : out.plus;
      back.current = false;
      act(intent, h);
    });
  };

  const stop = () =>
    run(async () => {
      setHeld(await call<Held>('/v1/plus/web/cancel'));
      setStopping(false);
    });

  /** What can still be bought: everything, or only lifetime once a paid plan is on (the server's rule). */
  const forSale = (h: Held): Plan[] => {
    if (!h.active || h.plan === 'trial') return ['year', 'month', 'life'];
    return h.plan === 'life' ? [] : ['life'];
  };

  /** What the account has now, in a line. */
  const status = (h: Held) => {
    if (!h.active || !h.plan) return `No ${plus.name} on this account yet.`;
    if (h.plan === 'life') return `You have ${plus.name} for life.`;
    const until = h.until ? day(h.until) : '';
    if (h.plan === 'trial') return `You’re trying ${plus.name} until ${until}.`;
    const name = PLANS[h.plan].name.toLowerCase();
    return h.renews ? `Your ${name} plan renews on ${until}.` : `${plus.name} stays until ${until}. It won’t renew.`;
  };

  const heading: Record<Step, string> = {
    email: intent.kind === 'trial' ? `Start your ${plus.trialDays} days` : intent.kind === 'buy' ? `${plus.name} ${PLANS[intent.plan].name}` : 'Your plan',
    code: 'Check your email',
    plan: 'Your plan',
    started: `Your ${plus.trialDays} days have started`,
    going: via === 'Paddle' ? 'One moment' : `Taking you to ${via}`,
    pay: `${plus.name} ${PLANS[payPlan].name}`,
    paid: 'Thank you',
    left: 'Nothing was charged',
  };

  /** The typed email is this tab's key's, so Continue shows the plan with no new code. */
  const known = !!key.current && key.current.until > Date.now() && key.current.email === norm(email);

  let body: ReactNode = null;
  if (step === 'email')
    body = (
      <form className={s.mForm} onSubmit={ask} noValidate>
        <p className={s.mText}>
          {intent.kind === 'buy'
            ? `${PLANS[intent.plan].line}. First, the email you use for Wealthit, so it goes on your account.`
            : intent.kind === 'trial'
              ? 'Enter the email you use for Wealthit. No payment, and it ends by itself.'
              : 'Enter the email you use for Wealthit to see or change your plan.'}
        </p>
        <label className={s.mField}>
          <span className={s.mLabel}>Email</span>
          <input
            className={s.mInput}
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            spellCheck={false}
            placeholder="you@example.com"
            value={email}
            onChange={e => setEmail(e.target.value)}
            aria-invalid={!!error || undefined}
          />
        </label>
        <button type="submit" className={s.gold} disabled={busy}>
          {busy ? (known ? 'Checking…' : 'Sending…') : known ? 'Continue' : 'Send me a code'}
        </button>
      </form>
    );
  else if (step === 'code')
    body = (
      <form className={s.mForm} onSubmit={verify} noValidate>
        <p className={s.mText}>
          If <strong>{email.trim()}</strong> has a Wealthit account, a 6-digit code is on its way. It works for 10 minutes.
        </p>
        <label className={s.mField}>
          <span className={s.mLabel}>Code</span>
          <input
            className={`${s.mInput} ${s.mCode}`}
            name="code"
            autoComplete="one-time-code"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            placeholder="000000"
            value={code}
            onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            aria-invalid={!!error || undefined}
          />
        </label>
        <button type="submit" className={s.gold} disabled={busy}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
        <div className={s.mLinks}>
          <button type="button" className={s.mLink} onClick={() => ask()} disabled={busy}>
            Send a new code
          </button>
          <button
            type="button"
            className={s.mLink}
            onClick={() => {
              setError('');
              setStep('email');
            }}
            disabled={busy}
          >
            Change email
          </button>
        </div>
      </form>
    );
  else if (step === 'plan' && held)
    body = (
      <div className={s.mForm}>
        <p className={s.mText}>{status(held)}</p>
        {!held.active && !held.trialUsed && (
          <button type="button" className={s.gold} onClick={() => act({ kind: 'trial' }, held)} disabled={busy}>
            Try {plus.name} for {plus.trialDays} days
          </button>
        )}
        {forSale(held).length > 0 && (
          <div className={s.mBuy}>
            <span className={s.mLabel}>{held.active && held.plan !== 'trial' ? 'Make it lifetime' : 'Pick a plan'}</span>
            {forSale(held).map(p => (
              <button key={p} type="button" className={s.mPlan} onClick={() => act({ kind: 'buy', plan: p }, held)} disabled={busy}>
                <span>
                  <strong>{PLANS[p].name}</strong>
                  <small>{PLANS[p].sub}</small>
                </span>
                <span className={s.mPrice}>{PLANS[p].price}</span>
              </button>
            ))}
          </div>
        )}
        {held.active && held.renews && (held.source === 'safepay' || held.source === 'paddle') && (
          <div className={s.mStop}>
            {stopping ? (
              <>
                <p className={s.mText}>
                  Stop renewing? {plus.name} stays until {held.until ? day(held.until) : 'the end of what you paid for'}, and nothing more is charged.
                </p>
                <div className={s.mLinks}>
                  <button type="button" className={s.mDanger} onClick={stop} disabled={busy}>
                    Stop renewing
                  </button>
                  <button type="button" className={s.mLink} onClick={() => setStopping(false)} disabled={busy}>
                    Keep it
                  </button>
                </div>
              </>
            ) : (
              <button type="button" className={s.mLink} onClick={() => setStopping(true)} disabled={busy}>
                Stop renewing
              </button>
            )}
          </div>
        )}
        <div className={s.mLinks}>
          <button
            type="button"
            className={s.mLink}
            onClick={() => {
              forget();
              setEmail('');
              setError('');
              setStopping(false);
              setStep('email');
            }}
            disabled={busy}
          >
            Use another email
          </button>
        </div>
      </div>
    );
  else if (step === 'started')
    body = (
      <div className={s.mForm}>
        <p className={s.mText}>
          Everything in {plus.name} is open on your account{held?.until ? ` until ${day(held.until)}` : ''}. Open Wealthit and it’s there. Nothing
          is charged, and it ends by itself.
        </p>
        <button type="button" className={s.gold} onClick={close}>
          Done
        </button>
      </div>
    );
  else if (step === 'going') body = <p className={s.mText}>{via === 'Paddle' ? 'One moment. Paddle’s checkout opens here.' : 'One moment. You’ll pay on Safepay’s own page, then come back here.'}</p>;
  else if (step === 'pay') {
    const fmt = (v?: number) => (v === undefined || !totals ? '' : new Intl.NumberFormat('en', { style: 'currency', currency: totals.currency }).format(v));
    body = (
      <div className={s.mForm}>
        {/* our own summary: the plan, and what Paddle will charge, tax included */}
        <div className={s.paySum}>
          <div className={s.payRow}>
            <span>{PLANS[payPlan].name}</span>
            <strong>{totals ? fmt(totals.total) : PLANS[payPlan].price}</strong>
          </div>
          <p className={s.payNote}>
            {PLANS[payPlan].line[0].toUpperCase() + PLANS[payPlan].line.slice(1)}.{totals && totals.tax ? ` Includes ${fmt(totals.tax)} tax.` : ''}
          </p>
        </div>
        {/* Paddle's own form, styled to match, inside this dialog */}
        <div className={`paddle-frame ${s.payFrame}`} />
        <p className={s.payNote}>Paid through Paddle, our reseller, in US dollars. Your card details go to Paddle, never to Wealthit.</p>
      </div>
    );
  } else if (step === 'paid')
    body = (
      <div className={s.mForm}>
        <p className={s.mText}>{via} is confirming your payment, and {plus.name} turns on in Wealthit as soon as it has. {via} emails you a receipt.</p>
        <button type="button" className={s.gold} onClick={close}>
          Done
        </button>
        <div className={s.mLinks}>
          <button type="button" className={s.mLink} onClick={() => setStep('email')}>
            See your plan
          </button>
        </div>
      </div>
    );
  else if (step === 'left')
    body = (
      <div className={s.mForm}>
        <p className={s.mText}>You left {via}’s checkout before paying. Pick a plan again whenever you like.</p>
        <button type="button" className={s.gold} onClick={close}>
          Back to the plans
        </button>
      </div>
    );

  return (
    <dialog
      ref={dialog}
      className={s.modal}
      aria-labelledby="plus-dialog-title"
      data-lenis-prevent=""
      onClose={() => {
        lenis?.start();
        setError('');
        // closed while paying: Paddle's form goes with it, and nothing is charged
        if (step === 'pay') paddleReady?.then(P => P.Checkout.close()).catch(() => {});
      }}
      onClick={e => {
        if (e.target === dialog.current) close();
      }}
    >
      <div className={s.mBox} aria-busy={busy || undefined}>
        <button type="button" className={s.mClose} onClick={close} aria-label="Close">
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        <PlusMark className={s.mMark} />
        <h2 id="plus-dialog-title" className={s.mTitle}>
          {heading[step]}
        </h2>
        {body}
        <p className={s.mError} role="alert">
          {error}
        </p>
      </div>
    </dialog>
  );
}
