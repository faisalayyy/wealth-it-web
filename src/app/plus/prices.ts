import { plus } from '@/lib/site';
import type { Where } from './where';

export type Plan = 'year' | 'month' | 'life';
type Card = { name: string; price: string; per: string; sub: string; line: string; badge?: string };

/**
 * The three plans as the page and its dialog name them (the app's plans screen, Hand-off.md, in
 * rupees, A636). Yearly is picked first; "Save 16%" is 1 − 2,999 ÷ (12 × 299).
 */
export const PLANS: Record<Plan, Card> = {
  year: {
    name: 'Yearly',
    price: plus.prices.year,
    per: 'a year',
    sub: 'Rs 249.92 a month, billed yearly',
    line: `${plus.prices.year} a year, renewing until you stop`,
    badge: 'Save 16%',
  },
  month: {
    name: 'Monthly',
    price: plus.prices.month,
    per: 'a month',
    sub: 'Pay as you go',
    line: `${plus.prices.month} a month, renewing until you stop`,
  },
  life: {
    name: 'For life',
    price: plus.prices.life,
    per: 'once',
    sub: 'One payment, never renews',
    line: `${plus.prices.life} once, and it never renews`,
  },
};

/**
 * Outside Pakistan, in US dollars through Paddle (A720). "Save 30%" is 1 − 24.99 ÷ (12 × 2.99).
 */
export const PLANS_ABROAD: Record<Plan, Card> = {
  year: {
    name: 'Yearly',
    price: plus.pricesAbroad.year,
    per: 'a year',
    sub: '$2.08 a month, billed yearly',
    line: `${plus.pricesAbroad.year} a year, renewing until you stop`,
    badge: 'Save 30%',
  },
  month: {
    name: 'Monthly',
    price: plus.pricesAbroad.month,
    per: 'a month',
    sub: 'Pay as you go',
    line: `${plus.pricesAbroad.month} a month, renewing until you stop`,
  },
  life: {
    name: 'For life',
    price: plus.pricesAbroad.life,
    per: 'once',
    sub: 'One payment, never renews',
    line: `${plus.pricesAbroad.life} once, and it never renews`,
  },
};

export const plansFor = (w: Where) => (w === 'pk' ? PLANS : PLANS_ABROAD);

/** Who takes the payment, and in what. */
export const paidIn = (w: Where) => (w === 'pk' ? 'Paid through Safepay, in rupees.' : 'Paid through Paddle, in US dollars.');
