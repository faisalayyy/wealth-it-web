'use client';

import { useEffect, useState } from 'react';
import { plus } from '@/lib/site';

/**
 * Which prices a visitor sees (A720): rupees through Safepay for connections in Pakistan, US dollars
 * through Paddle for everyone else. Wealthit's server decides from the connection, and refuses the
 * rupee checkout anywhere else; the page never asks or says where. Until the server answers, the
 * browser's time zone is the guess.
 */
export type Where = 'pk' | 'world';

const EVENT = 'wealthit:where';
let current: Where | null = null;
let asked: Promise<Where> | null = null;

function guess(): Where {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Karachi' ? 'pk' : 'world';
  } catch {
    return 'world';
  }
}

export function getWhere(): Where {
  current ??= guess();
  return current;
}

/** The server's answer, asked once per page; the guess while it can't be reached (asked again next time). */
export function whereNow(): Promise<Where> {
  asked ??= (async () => {
    try {
      if (!plus.api) return getWhere();
      const r = await fetch(`${plus.api}/v1/plus/web/where`, { signal: AbortSignal.timeout(15000) });
      const j = r.ok ? ((await r.json()) as { where?: string }) : {};
      if (j.where !== 'pk' && j.where !== 'world') throw new Error('where');
      current = j.where;
      window.dispatchEvent(new CustomEvent(EVENT));
      return current;
    } catch {
      asked = null;
      return getWhere();
    }
  })();
  return asked;
}

/** The prices to show; the static page renders rupees first, then the guess, then the server's answer. */
export function useWhere(): Where {
  const [w, setW] = useState<Where>('pk');
  useEffect(() => {
    const on = () => setW(getWhere());
    on();
    window.addEventListener(EVENT, on);
    void whereNow();
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return w;
}
