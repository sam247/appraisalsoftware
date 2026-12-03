"use client";

import { Suspense, useRef, useState } from "react";
import { PRIMARY_CTA_LABEL } from "@/lib/links";
import { trackEvent } from "@/lib/analytics/events";
import { createClient } from "@/lib/supabase/client";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CAPTCHA_ERROR, useTurnstile } from "@/components/ui/turnstile";
import { isFreeEmail, WORK_EMAIL_REQUIRED } from "@/lib/auth/work-email";
import { Logo, BrandMark } from "@/components/home/Logo";

export default function SignupPage() {
  return (
    <Suspense fallback={null}>
      <SignupForm />
    </Suspense>
  );
}

function SignupForm() {
  const searchParams = useSearchParams();
  // Invited admins join an existing workspace instead of creating one.
  const inviteParam = searchParams.get("invite");
  const inviteToken = inviteParam && /^[A-Za-z0-9_-]{16,}$/.test(inviteParam) ? inviteParam : null;
  const [fullName, setFullName] = useState("");
  const [orgName, setOrgName] = useState("");
  const [email, setEmail] = useState(() => searchParams.get("email") ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const signupStarted = useRef(false);
  const { widget: captcha, getToken } = useTurnstile();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    // Checked before creating the login, so nobody is left with an account
    // that can't start a workspace. The database enforces the same rule.
    if (!inviteToken && isFreeEmail(email)) {
      setError(WORK_EMAIL_REQUIRED);
      return;
    }
    setLoading(true);

    let captchaToken: string | undefined;
    try {
      captchaToken = await getToken();
    } catch {
      setError(CAPTCHA_ERROR);
      setLoading(false);
      return;
    }

    const supabase = createClient();

    // 1. Sign up — profile row comes from on_auth_user_created.
    // Hosted Confirm Email may omit a session; continue via password sign-in.
    const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName }, captchaToken },
    });

    const alreadyRegistered =
      !!signUpError &&
      /already\s+(been\s+)?registered|already exists|user already/i.test(
        signUpError.message,
      );

    if (signUpError && !alreadyRegistered) {
      setError(signUpError.message);
      setLoading(false);
      return;
    }

    // 2. Ensure a JWT for bootstrap (reuse signup session when present).
    if (!signUpData?.session) {
      // CAPTCHA tokens are single use, so sign-in needs a fresh one.
      let signInToken: string | undefined;
      try {
        signInToken = await getToken();
      } catch {
        setError(CAPTCHA_ERROR);
        setLoading(false);
        return;
      }
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password,
        options: { captchaToken: signInToken },
      });
      if (signInError) {
        setError(
          /email not confirmed/i.test(signInError.message)
            ? "Your email still needs confirming. Refresh and try again, or contact support."
            : signInError.message,
        );
        setLoading(false);
        return;
      }
    }

    if (inviteToken) {
      trackEvent("sign_up");
      router.push(`/invite/${inviteToken}`);
      router.refresh();
      return;
    }

    // 3. Bootstrap org (creates org + owner membership + copies builtin templates)
    const { error: rpcError } = await supabase.rpc("bootstrap_organization", {
      p_name: orgName,
    });

    if (rpcError) {
      const msg = /already belongs to an organisation|already_has_org/i.test(
        rpcError.message,
      )
        ? "You already belong to an organisation. Sign in instead."
        : rpcError.message;
      setError(msg);
      setLoading(false);
      return;
    }

    trackEvent("sign_up");
    // Visitors who picked a paid plan on Pricing continue straight to checkout.
    const plan = new URLSearchParams(window.location.search).get("plan");
    router.push(plan === "pro" || plan === "organisation" ? "/dashboard/upgrade" : "/dashboard");
    router.refresh();
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-surface px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <Link href="/" className="mb-8 flex flex-col items-center gap-3" aria-label="appraisal.software home">
            <BrandMark size={56} />
            <Logo size="lg" />
          </Link>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
            {inviteToken ? "Join your team" : "Start Free"}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {inviteToken
              ? "Create your account to accept the invitation. Use the email address it was sent to."
              : "Free forever for up to 10 active employees, 1 active campaign and 1 admin. No card required."}
          </p>
        </div>

        <form onChange={() => { if (!signupStarted.current && trackEvent("signup_start")) signupStarted.current = true; }} onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="full_name"
              className="block text-sm font-medium text-foreground"
            >
              Your full name
            </label>
            <input
              id="full_name"
              type="text"
              autoComplete="name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full field"
              placeholder="Alex Johnson"
            />
          </div>

          {!inviteToken && <div className="space-y-1.5">
            <label
              htmlFor="org_name"
              className="block text-sm font-medium text-foreground"
            >
              Organisation name
            </label>
            <input
              id="org_name"
              type="text"
              required
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              className="w-full field"
              placeholder="Acme Ltd"
            />
          </div>}

          <div className="space-y-1.5">
            <label
              htmlFor="email"
              className="block text-sm font-medium text-foreground"
            >
              Work email
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full field"
              placeholder="you@company.com"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="password"
              className="block text-sm font-medium text-foreground"
            >
              Password
            </label>
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full field"
              placeholder="Min 8 characters"
            />
          </div>

          {captcha}

          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? "Setting up…" : PRIMARY_CTA_LABEL}
          </Button>

          <p className="text-center text-xs text-muted-foreground">
            Before signing up, review the current{" "}
            <a
              href="https://disclosurely.com/terms"
              className="underline hover:text-foreground"
              target="_blank"
              rel="noreferrer"
            >
              Disclosurely terms
            </a>{" "}
            and{" "}
            <a
              href="https://disclosurely.com/privacy"
              className="underline hover:text-foreground"
              target="_blank"
              rel="noreferrer"
            >
              Disclosurely privacy policy
            </a>
            .
          </p>
        </form>

        <p className="mt-6 text-center text-sm text-muted-foreground">
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-primary hover:underline">
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
