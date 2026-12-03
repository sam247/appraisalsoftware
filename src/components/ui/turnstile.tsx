"use client";

import { useCallback, useRef, type ReactNode } from "react";

/**
 * Cloudflare Turnstile CAPTCHA for Supabase Auth.
 *
 * Supabase checks the token server-side once CAPTCHA protection is switched on
 * (Dashboard → Authentication → Attack Protection), so bots calling the auth
 * API directly are blocked too. With NEXT_PUBLIC_TURNSTILE_SITE_KEY unset the
 * widget renders nothing and getToken() resolves undefined, so auth keeps
 * working until both halves are configured.
 *
 * Tokens are single use: each getToken() call returns a fresh one.
 */

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const TOKEN_TIMEOUT_MS = 30_000;

type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile failed to load"));
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error("Turnstile failed to load"));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

export const CAPTCHA_ERROR =
  "We couldn't verify you're human. Please complete the check below and try again.";

export function useTurnstile(): {
  widget: ReactNode;
  getToken: () => Promise<string | undefined>;
} {
  const widgetId = useRef<string | null>(null);
  const token = useRef<string | null>(null);
  const waiters = useRef<((t: string) => void)[]>([]);

  // Callback ref: (re)renders whenever the container mounts, e.g. when a form
  // is shown again after a success state.
  const containerRef = useCallback((el: HTMLDivElement | null) => {
    if (!SITE_KEY || !el) return;
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        if (cancelled || !el.isConnected) return;
        token.current = null;
        widgetId.current = api.render(el, {
          sitekey: SITE_KEY,
          action: "auth",
          "refresh-expired": "auto",
          callback: (t: string) => {
            const waiter = waiters.current.shift();
            if (waiter) waiter(t);
            else token.current = t;
          },
          "expired-callback": () => {
            token.current = null;
          },
          "error-callback": () => {
            token.current = null;
          },
        });
      })
      .catch(() => {
        /* getToken() times out and the form shows CAPTCHA_ERROR */
      });
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
      token.current = null;
    };
  }, []);

  const getToken = useCallback(async (): Promise<string | undefined> => {
    if (!SITE_KEY) return undefined;
    const ready = token.current;
    token.current = null;
    // Once a token is handed out it's spent, so start solving the next one.
    if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
    if (ready) return ready;
    return new Promise((resolve, reject) => {
      const waiter = (t: string) => {
        clearTimeout(timer);
        resolve(t);
      };
      const timer = setTimeout(() => {
        waiters.current = waiters.current.filter((w) => w !== waiter);
        reject(new Error(CAPTCHA_ERROR));
      }, TOKEN_TIMEOUT_MS);
      waiters.current.push(waiter);
    });
  }, []);

  const widget = SITE_KEY ? <div ref={containerRef} className="flex justify-center" /> : null;
  return { widget, getToken };
}
