'use client';

import { useEffect, useState } from 'react';

/**
 * Where the buyer pays from (A720): Pakistan pays through Safepay in rupees, everyone else through
 * Paddle in US dollars. The first guess is the browser's time zone; the switch above the plans
 * changes it, for this page only (nothing is stored).
 */
export type Where = 'pk' | 'world';

const EVENT = 'wealthit:where';
let current: Where | null = null;

function guess(): Where {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Karachi' ? 'pk' : 'world';
  } catch {
    return 'pk';
  }
}

export function getWhere(): Where {
  current ??= guess();
  return current;
}

export function setWhere(w: Where) {
  current = w;
  window.dispatchEvent(new CustomEvent(EVENT));
}

/** The current choice; the static page renders Pakistan first and moves to the guess at once. */
export function useWhere(): Where {
  const [w, setW] = useState<Where>('pk');
  useEffect(() => {
    const on = () => setW(getWhere());
    on();
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return w;
}
