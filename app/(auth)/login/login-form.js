"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Mail, Lock } from "lucide-react";
import { loginSchema } from "@/lib/validations/login";
import { loginUser } from "@/actions/auth/login";
import { normalizeCallbackUrl } from "@/lib/safe-callback-url";
import AuthForm from "@/components/auth-form";

export default function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const callbackUrl = normalizeCallbackUrl(
    searchParams.get("callbackUrl"),
    "",
    typeof window !== "undefined" ? window.location.origin : null
  );
  const prefillEmail = searchParams.get("email") || "";
  // Set when the account exists but its address is not confirmed yet: the
  // verification email very often lands in spam, so offer a fresh link
  // right here instead of leaving the customer stuck on an error.
  const [unverifiedEmail, setUnverifiedEmail] = useState(null);

  const onSubmit = async (data) => {
    setUnverifiedEmail(null);
    const response = await loginUser(data);

    if (!response.success) {
      if (response.emailNotVerified) setUnverifiedEmail(String(data.email ?? "").trim());
      return response; // Return to AuthForm to display error banner
    }

    // A callbackUrl means the person was sent here mid-checkout/booking
    // (e.g. the "an account already exists" nudge) — send them back to
    // exactly where they were instead of the generic role-based default.
    const redirectTo = callbackUrl || response.redirectTo || "/dashboard";

    window.location.href = redirectTo;
    router.replace(redirectTo);
    router.refresh();

    return {
      success: true,
      message: "Connexion réussie. Redirection en cours…",
      redirectTo,
    };
  };

  // Thread callbackUrl into the register link so that if the user chooses
  // to sign up instead, the pending rental request (or any other redirect
  // intent) is preserved through the full register → verify → login flow.
  //
  // Gated on `mounted` rather than read straight off callbackUrl: Next's
  // client-side router cache can hydrate this page's Suspense boundary
  // against a render cached from an earlier visit to /login in the same
  // tab, so a callbackUrl-derived href can disagree between the server
  // HTML and the first client pass — React then refuses to patch the
  // mismatched <Link href> and logs a hydration error. Deferring to after
  // mount guarantees the first client render always matches the server's
  // bare "/register" default; the real href with callbackUrl attaches a
  // moment later, same timing as any other post-hydration client state.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const registerHref = mounted && callbackUrl
    ? `/register?callbackUrl=${encodeURIComponent(callbackUrl)}`
    : "/register";

  return (
    <AuthForm
      subtitle="Connectez-vous à votre espace Meri Beauty"
      defaultValues={{ email: prefillEmail }}
      fields={[
        {
          name: "email",
          label: "Adresse e-mail",
          type: "email",
          placeholder: "you@example.com",
          icon: Mail,
        },
        {
          name: "password",
          label: "Mot de passe",
          type: "password",
          placeholder: "••••••••",
          icon: Lock,
        },
      ]}
      schema={loginSchema}
      onSubmit={onSubmit}
      submitText="Se connecter"
      loadingText="Connexion en cours…"
      footerText="Vous n'avez pas encore de compte ?"
      footerLinkHref={registerHref}
      footerLinkText="Créer un compte"
      extraElements={() => (
        <>
        {unverifiedEmail && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
            <p className="leading-relaxed">
              Vous n&apos;avez pas reçu l&apos;e-mail ? Regardez dans vos <strong>spams</strong> ou{" "}
              <strong>courriers indésirables</strong>, ou demandez un nouveau lien.
            </p>
            <Link
              href={`/verify-email?email=${encodeURIComponent(unverifiedEmail)}${callbackUrl ? `&callbackUrl=${encodeURIComponent(callbackUrl)}` : ""}`}
              className="mt-2 inline-block font-semibold text-[#2F3A2E] underline underline-offset-2 hover:text-[#3d4d3c] dark:text-[#a8c4a2]"
            >
              Renvoyer le lien de vérification
            </Link>
          </div>
        )}
        <div className="flex items-center justify-between">
          <div />

          <div className="text-sm">
            <Link
              href="/forgot-password"
              className="font-semibold text-[#2F3A2E] hover:text-[#3d4d3c] dark:text-[#a8c4a2] dark:hover:text-[#c2d9bc] transition-colors"
            >
              Mot de passe oublié ?
            </Link>
          </div>
        </div>
        </>
      )}
    />
  );
}
