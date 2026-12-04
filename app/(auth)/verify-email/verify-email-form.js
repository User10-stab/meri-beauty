"use client";

import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { signIn } from "next-auth/react";
import { Mail, Loader2, Sparkles, AlertCircle, Check, ArrowLeft, RefreshCcw } from "lucide-react";
import { resendVerificationSchema } from "@/lib/validations/resend-verification";
import { resendVerificationEmail, verifyEmail } from "@/actions/auth/verify-email";
import { retryCheckoutSession } from "@/actions/shared/resume-checkout-after-verification";
import { normalizeCallbackUrl } from "@/lib/safe-callback-url";

export default function VerifyEmailForm({
  success,
  message,
  redirectUrl,
  paymentFailed = false,
  paymentFailedMessage,
  resumeType,
  resumeId,
  resumeToken,
  defaultEmail = "",
  verificationToken = "",
  autoVerify = false,
  justSent = false,
  callbackUrl = "",
}) {
  const [isLoading, setIsLoading] = useState(false);
  const [serverError, setServerError] = useState(null);
  const [serverSuccess, setServerSuccess] = useState(null);
  const [retryingPayment, setRetryingPayment] = useState(false);
  const [retryError, setRetryError] = useState(null);
  const [verifyingEmail, setVerifyingEmail] = useState(false);
  const [verificationResult, setVerificationResult] = useState(null);
  const [resumingReservation, setResumingReservation] = useState(false);
  const autoSubmittedRef = useRef(false);

  const effectiveSuccess = verificationResult?.success ?? success;
  const effectiveMessage = verificationResult?.message ?? message;
  const effectiveRedirectUrl =
    verificationResult?.success && verificationResult?.resumeSuccess && verificationResult?.resumeUrl
      ? verificationResult.resumeUrl
      : redirectUrl;
  const effectivePaymentFailed =
    paymentFailed ||
    Boolean(verificationResult?.success && verificationResult?.resumeType && !verificationResult?.resumeSuccess);
  const effectivePaymentFailedMessage = verificationResult?.resumeMessage ?? paymentFailedMessage;
  const effectiveResumeType = verificationResult?.resumeType ?? resumeType;
  const effectiveResumeId = verificationResult?.resumeId ?? resumeId;
  const effectiveResumeToken = verificationResult?.resumeToken ?? resumeToken;

  // If the user arrived here mid-rental-request flow, the return URL was
  // stored in localStorage by BecomePartner before redirecting to auth.
  // Thread it into the "Sign In" button so after login they land back on
  // the form page (with the pending request still in localStorage).
  const [loginHref, setLoginHref] = useState("/login");
  useEffect(() => {
    const params = new URLSearchParams();
    if (defaultEmail) params.set("email", defaultEmail);
    try {
      // An explicit ?callbackUrl= (forwarded from register/login) wins over
      // the rental-request fallback kept in localStorage.
      let returnUrl = callbackUrl;
      if (!returnUrl) {
        try {
          returnUrl = localStorage.getItem("pendingRentalReturnUrl");
        } catch {
          returnUrl = "";
        }
      }
      const safe = normalizeCallbackUrl(returnUrl, "", window.location.origin);
      if (safe) params.set("callbackUrl", safe);
    } catch {
      // Unusable return path — /login alone is fine.
    }
    const query = params.toString();
    setLoginHref(`/login${query ? `?${query}` : ""}`);
  }, [callbackUrl, defaultEmail]);

  // Checkout-issued token that verified successfully and already has a
  // Stripe/success URL ready — leave immediately rather than making the
  // person click anything.
  useEffect(() => {
    if (effectiveRedirectUrl) window.location.href = effectiveRedirectUrl;
  }, [effectiveRedirectUrl]);

  async function handleRetryPayment() {
    if (!effectiveResumeToken) {
      setRetryError("Ce lien de reprise a expiré. Veuillez vous connecter pour finaliser votre commande.");
      return;
    }
    setRetryingPayment(true);
    setRetryError(null);
    const result = await retryCheckoutSession({
      resumeType: effectiveResumeType,
      resumeId: effectiveResumeId,
      resumeToken: effectiveResumeToken,
    });
    if (result.success && result.url) {
      window.location.href = result.url;
      return;
    }
    setRetryError(result.message || "Le paiement n'a pas pu démarrer. Veuillez réessayer.");
    setRetryingPayment(false);
  }

  async function handleVerifyEmail() {
    if (!verificationToken) return;
    setVerifyingEmail(true);
    setServerError(null);
    const result = await verifyEmail(verificationToken);
    setVerificationResult(result);
    setVerifyingEmail(false);
  }

  // One-click links (reservation or post-signup — signed marker validated
  // server-side in page.js) verify immediately on load: the button in the
  // email IS the single click. Runs once, as a POST-backed Server Action —
  // a plain prefetch without JavaScript execution never reaches this.
  useEffect(() => {
    if (autoVerify && verificationToken && !verificationResult && !autoSubmittedRef.current) {
      autoSubmittedRef.current = true;
      handleVerifyEmail();
    }
    // handleVerifyEmail is stable (no props/state captured) — run once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoVerify, verificationToken]);

  // Reservation resume: the address is now verified, so sign the customer
  // straight back in (short-lived, email-bound autologin token minted by
  // verifyEmail) and return them to the exact booking they left — the form
  // there restores their snapshot and opens the step after the client
  // information step. Post-signup tokens ("SIGNUP") take the same path with
  // resumeId "/" — verified, signed in, home. A hard navigation reloads the
  // server session.
  useEffect(() => {
    const result = verificationResult;
    if (
      !result?.success ||
      (result.resumeType !== "RESERVATION" && result.resumeType !== "SIGNUP") ||
      !result.resumeId
    )
      return;
    let cancelled = false;
    (async () => {
      setResumingReservation(true);
      let target = "";
      try {
        target = normalizeCallbackUrl(result.resumeId, "", window.location.origin);
      } catch {
        target = "";
      }
      if (!target) {
        // Unusable return path (should not happen — it was validated at
        // token creation): stop here and fall through to the generic
        // "verified, go sign in" card below. The account is verified and
        // the customer knows their password.
        if (!cancelled) setResumingReservation(false);
        return;
      }
      try {
        if (result.email && result.autologinToken) {
          await signIn("credentials", {
            email: result.email,
            autologinToken: result.autologinToken,
            redirect: false,
          });
        }
      } catch {
        // Sign-in failure is non-fatal: the address is verified either way
        // and the customer can sign in with their chosen password.
      }
      if (!cancelled) {
        // Hard navigation on purpose: the customer just signed in and the
        // destination re-renders server-side with the fresh session.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = target;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [verificationResult]);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(resendVerificationSchema),
    defaultValues: {
      email: defaultEmail,
    },
  });

  useEffect(() => {
    if (defaultEmail) reset({ email: defaultEmail });
  }, [defaultEmail, reset]);

  // Defined before any early-return blocks below so it's always initialized
  // when referenced via handleSubmit(onSubmit) further down.
  const onSubmit = async (data) => {
    setIsLoading(true);
    setServerError(null);
    setServerSuccess(null);

    try {
      const response = await resendVerificationEmail(data);

      if (!response.success) {
        if (response.errors) {
          Object.entries(response.errors).forEach(([field, message]) => {
            if (message) {
              setServerError(message);
            }
          });
        }
        setServerError(response.message);
        setIsLoading(false);
        return;
      }

      setServerSuccess(response.message);
      reset();
      setIsLoading(false);
    } catch (error) {
      console.error("[resendVerificationEmail] submit error:", error);
      setServerError("Une erreur inattendue est survenue. Veuillez réessayer.");
      setIsLoading(false);
    }
  };

  if (verificationToken && !verificationResult) {
    // One-click reservation link: verify straight away, no second button.
    if (autoVerify) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-radial from-[#f4f6f4] via-[#f8faf7] to-[#eef2ed] px-4 py-12 sm:px-6 lg:px-8 dark:from-[#0f1410] dark:via-[#131a12] dark:to-[#111811]">
          <div className="max-w-md w-full space-y-6 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md p-8 sm:p-10 rounded-3xl shadow-2xl border border-[#2F3A2E]/10 dark:border-[#2F3A2E]/30 text-center">
            <Loader2 className="mx-auto h-8 w-8 animate-spin text-[#2F3A2E] dark:text-[#a8c4a2]" />
            <h2 className="text-xl font-bold text-[#2F3A2E] dark:text-[#a8c4a2] font-serif">Vérification en cours</h2>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">Nous confirmons votre adresse e-mail…</p>
          </div>
        </div>
      );
    }
    return (
      <div className="min-h-screen flex items-center justify-center bg-radial from-[#f4f6f4] via-[#f8faf7] to-[#eef2ed] px-4 py-12 sm:px-6 lg:px-8 dark:from-[#0f1410] dark:via-[#131a12] dark:to-[#111811]">
        <div className="max-w-md w-full space-y-6 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md p-8 sm:p-10 rounded-3xl shadow-2xl border border-[#2F3A2E]/10 dark:border-[#2F3A2E]/30 text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400">
            <Mail className="h-6 w-6" />
          </div>
          <h2 className="text-2xl font-bold text-[#2F3A2E] dark:text-[#a8c4a2] font-serif">
            Confirmer votre e-mail
          </h2>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 leading-relaxed">
            Cliquez sur le bouton ci-dessous pour activer votre compte. Le lien n&apos;est plus consommé au simple chargement de cette page.
          </p>
          <button
            type="button"
            onClick={handleVerifyEmail}
            disabled={verifyingEmail}
            className="w-full inline-flex justify-center items-center gap-2 py-3.5 px-4 text-sm font-semibold rounded-2xl text-white bg-[#2F3A2E] hover:bg-[#3d4d3c] transition-all shadow-md active:scale-[0.98] disabled:opacity-70"
          >
            {verifyingEmail ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> Confirmation...
              </>
            ) : (
              "Confirmer mon adresse e-mail"
            )}
          </button>
        </div>
      </div>
    );
  }

  // Reservation token verified — signing back in and returning to the
  // booking (or home for a post-signup token). Covers the instant before
  // the hard navigation away.
  if (resumingReservation) {
    const isSignup = verificationResult?.resumeType === "SIGNUP";
    return (
      <div className="min-h-screen flex items-center justify-center bg-radial from-[#f4f6f4] via-[#f8faf7] to-[#eef2ed] px-4 py-12 sm:px-6 lg:px-8 dark:from-[#0f1410] dark:via-[#131a12] dark:to-[#111811]">
        <div className="max-w-md w-full space-y-6 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md p-8 sm:p-10 rounded-3xl shadow-2xl border border-[#2F3A2E]/10 dark:border-[#2F3A2E]/30 text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400">
            <Check className="h-6 w-6" />
          </div>
          <h2 className="text-xl font-bold text-[#2F3A2E] dark:text-[#a8c4a2] font-serif">E-mail confirmé</h2>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">{isSignup ? "Redirection vers l'accueil…" : "Retour à votre réservation…"}</p>
        </div>
      </div>
    );
  }

  // Checkout-issued token, verified, and already has somewhere to go —
  // the useEffect above is navigating away; this just covers the instant
  // before that happens so the screen isn't blank.
  if (effectiveRedirectUrl) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-radial from-[#f4f6f4] via-[#f8faf7] to-[#eef2ed] px-4 py-12 sm:px-6 lg:px-8 dark:from-[#0f1410] dark:via-[#131a12] dark:to-[#111811]">
        <div className="max-w-md w-full space-y-6 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md p-8 sm:p-10 rounded-3xl shadow-2xl border border-[#2F3A2E]/10 dark:border-[#2F3A2E]/30 text-center">
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-[#2F3A2E] dark:text-[#a8c4a2]" />
          <h2 className="text-xl font-bold text-[#2F3A2E] dark:text-[#a8c4a2] font-serif">Email confirmé</h2>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">Redirection vers le paiement...</p>
        </div>
      </div>
    );
  }

  // Checkout-issued token verified successfully, but starting payment
  // failed (e.g. a Stripe hiccup) — the account is real and credentialed
  // either way, so this offers a manual retry instead of a dead end.
  if (effectivePaymentFailed) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-radial from-[#f4f6f4] via-[#f8faf7] to-[#eef2ed] px-4 py-12 sm:px-6 lg:px-8 dark:from-[#0f1410] dark:via-[#131a12] dark:to-[#111811]">
        <div className="max-w-md w-full space-y-6 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md p-8 sm:p-10 rounded-3xl shadow-2xl border border-[#2F3A2E]/10 dark:border-[#2F3A2E]/30 text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400">
            <Check className="h-6 w-6" />
          </div>
          <h2 className="text-xl font-bold text-[#2F3A2E] dark:text-[#a8c4a2] font-serif">Email confirmé</h2>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 leading-relaxed">
            Votre compte est vérifié et vous pouvez vous connecter avec le mot de passe choisi. En revanche, le paiement
            n&apos;a pas pu démarrer{effectivePaymentFailedMessage ? ` (${effectivePaymentFailedMessage})` : ""}.
          </p>
          {retryError && (
            <div className="flex items-center gap-3 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 dark:bg-red-950/30 dark:border-red-900/50 dark:text-red-300 text-sm text-left">
              <AlertCircle className="h-5 w-5 shrink-0" />
              <p>{retryError}</p>
            </div>
          )}
          <button
            type="button"
            onClick={handleRetryPayment}
            disabled={retryingPayment}
            className="w-full inline-flex justify-center items-center gap-2 py-3.5 px-4 text-sm font-semibold rounded-2xl text-white bg-[#2F3A2E] hover:bg-[#3d4d3c] transition-all shadow-md active:scale-[0.98] disabled:opacity-70"
          >
            {retryingPayment ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> Nouvelle tentative...
              </>
            ) : (
              "Réessayer le paiement"
            )}
          </button>
        </div>
      </div>
    );
  }

  if (effectiveSuccess && effectiveMessage) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-radial from-[#f4f6f4] via-[#f8faf7] to-[#eef2ed] px-4 py-12 sm:px-6 lg:px-8 dark:from-[#0f1410] dark:via-[#131a12] dark:to-[#111811]">
        <div className="max-w-md w-full space-y-8 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md p-8 sm:p-10 rounded-3xl shadow-2xl border border-[#2F3A2E]/10 dark:border-[#2F3A2E]/30 text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400">
            <Check className="h-6 w-6" />
          </div>
          <h2 className="text-2xl font-bold text-[#2F3A2E] dark:text-[#a8c4a2] font-serif">
            Adresse e-mail confirmée
          </h2>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 leading-relaxed">
            {effectiveMessage}
          </p>
          <div className="pt-2">
            <Link
              href={loginHref}
              className="w-full inline-flex justify-center items-center gap-2 py-3.5 px-4 text-sm font-semibold rounded-2xl text-white bg-[#2F3A2E] hover:bg-[#3d4d3c] transition-all shadow-md active:scale-[0.98]"
            >
              Se connecter
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!effectiveSuccess && effectiveMessage) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-radial from-[#f4f6f4] via-[#f8faf7] to-[#eef2ed] px-4 py-12 sm:px-6 lg:px-8 dark:from-[#0f1410] dark:via-[#131a12] dark:to-[#111811]">
        <div className="max-w-md w-full space-y-8 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md p-8 sm:p-10 rounded-3xl shadow-2xl border border-[#2F3A2E]/10 dark:border-[#2F3A2E]/30">
          <div className="text-center space-y-3">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-red-100 dark:bg-red-950/40 text-red-600 dark:text-red-400">
              <AlertCircle className="h-6 w-6" />
            </div>
            <h2 className="text-2xl font-bold text-[#2F3A2E] dark:text-[#a8c4a2] font-serif">
              Échec de la vérification
            </h2>
            <p className="text-sm text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {effectiveMessage}
            </p>
          </div>

          {serverError && (
            <div className="flex items-center gap-3 p-4 rounded-2xl bg-red-50 border border-red-200 text-red-800 dark:bg-red-950/30 dark:border-red-900/50 dark:text-red-300 text-sm">
              <AlertCircle className="h-5 w-5 shrink-0" />
              <p className="font-medium">{serverError}</p>
            </div>
          )}

          {serverSuccess && (
            <div className="flex items-center gap-3 p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 dark:bg-emerald-950/30 dark:border-emerald-900/50 dark:text-emerald-300 text-sm">
              <Check className="h-5 w-5 shrink-0" />
              <p className="font-medium">{serverSuccess}</p>
            </div>
          )}

          <form className="mt-8 space-y-6" onSubmit={handleSubmit(onSubmit)}>
            <div className="space-y-4">
              <div className="space-y-1">
                <label
                  htmlFor="email"
                  className="block text-xs font-semibold text-zinc-600 dark:text-zinc-400 uppercase tracking-wider"
                >
                  Adresse e-mail
                </label>
                <div className="relative rounded-2xl shadow-sm">
                  <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                    <Mail className="h-5 w-5 text-zinc-400 dark:text-zinc-500" />
                  </div>
                  <input
                    id="email"
                    type="email"
                    autoComplete="email"
                    disabled={isLoading}
                    {...register("email")}
                    className={`block w-full pl-11 pr-4 py-3.5 bg-zinc-50/50 dark:bg-zinc-800/30 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 rounded-2xl border ${
                      errors.email
                        ? "border-red-400 focus:ring-red-400/40 focus:border-red-500"
                        : "border-zinc-200/80 dark:border-zinc-700 focus:ring-[#2F3A2E]/30 focus:border-[#2F3A2E] dark:focus:ring-[#a8c4a2]/30 dark:focus:border-[#a8c4a2]"
                    } focus:outline-none focus:ring-4 transition-all duration-200`}
                    placeholder="you@example.com"
                  />
                </div>
                {errors.email && (
                  <p className="text-xs text-red-600 dark:text-red-400 font-medium pl-1 animate-in fade-in duration-150">
                    {errors.email.message}
                  </p>
                )}
              </div>
            </div>

            <div>
              <button
                type="submit"
                disabled={isLoading}
                className="group relative w-full flex justify-center py-4 px-4 border border-transparent text-sm font-semibold rounded-2xl text-white bg-[#2F3A2E] hover:bg-[#3d4d3c] focus:outline-none focus:ring-4 focus:ring-[#2F3A2E]/40 dark:focus:ring-[#a8c4a2]/30 transition-all duration-300 ease-out shadow-lg hover:shadow-[#2F3A2E]/25 active:scale-[0.98] disabled:opacity-70 disabled:cursor-not-allowed disabled:active:scale-100"
              >
                {isLoading ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-5 w-5 animate-spin" />
                    Envoi en cours…
                  </span>
                ) : (
                  <span className="flex items-center gap-2">
                    <RefreshCcw className="h-4 w-4" />
                    Renvoyer le lien de vérification
                  </span>
                )}
              </button>
            </div>
          </form>

          <div className="text-center mt-4">
            <Link
              href={loginHref}
              className="inline-flex items-center gap-2 text-sm font-semibold text-[#2F3A2E] hover:text-[#3d4d3c] dark:text-[#a8c4a2] dark:hover:text-[#c2d9bc] transition-colors"
            >
              <ArrowLeft className="h-4 w-4" />
              Retour à la connexion
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-radial from-[#f4f6f4] via-[#f8faf7] to-[#eef2ed] px-4 py-12 sm:px-6 lg:px-8 dark:from-[#0f1410] dark:via-[#131a12] dark:to-[#111811]">
      <div className="max-w-md w-full space-y-8 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md p-8 sm:p-10 rounded-3xl shadow-2xl border border-[#2F3A2E]/10 dark:border-[#2F3A2E]/30">
        <div className="text-center space-y-3">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-[#2F3A2E] text-white shadow-md">
            <Sparkles className="h-6 w-6" />
          </div>
          <h2 className="text-3xl font-extrabold tracking-tight text-[#2F3A2E] dark:text-[#a8c4a2] font-serif">
            {justSent ? "Vérifiez votre boîte mail" : "Confirmez votre adresse e-mail"}
          </h2>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            {justSent && defaultEmail ? (
              <>
                Votre compte est créé. Nous avons envoyé un lien de confirmation à{" "}
                <strong className="text-[#2F3A2E] dark:text-[#a8c4a2]">{defaultEmail}</strong>. Cliquez dessus pour
                activer votre compte.
              </>
            ) : (
              "Saisissez votre adresse e-mail pour recevoir un nouveau lien de vérification"
            )}
          </p>
        </div>

        <div className="flex items-start gap-3 p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 dark:bg-amber-950/30 dark:border-amber-900/50 dark:text-amber-200 text-sm">
          <Mail className="h-5 w-5 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            Vous ne trouvez pas l&apos;e-mail ? Regardez dans vos <strong>spams</strong> ou{" "}
            <strong>courriers indésirables</strong> (expéditeur : Meri Beauty). Le lien est valable 24 h.
            {justSent ? " Toujours rien ? Renvoyez-le ci-dessous." : ""}
          </p>
        </div>

        {serverError && (
          <div className="flex items-center gap-3 p-4 rounded-2xl bg-red-50 border border-red-200 text-red-800 dark:bg-red-950/30 dark:border-red-900/50 dark:text-red-300 text-sm animate-in fade-in slide-in-from-top-2 duration-250">
            <AlertCircle className="h-5 w-5 shrink-0" />
            <p className="font-medium">{serverError}</p>
          </div>
        )}

        {serverSuccess && (
          <div className="flex items-center gap-3 p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 dark:bg-emerald-950/30 dark:border-emerald-900/50 dark:text-emerald-300 text-sm animate-in fade-in slide-in-from-top-2 duration-250">
            <Check className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <p className="font-medium">{serverSuccess}</p>
          </div>
        )}

        <form className="mt-8 space-y-6" onSubmit={handleSubmit(onSubmit)}>
          <div className="space-y-4">
            <div className="space-y-1">
              <label
                htmlFor="email"
                className="block text-xs font-semibold text-zinc-600 dark:text-zinc-400 uppercase tracking-wider"
              >
                Adresse e-mail
              </label>
              <div className="relative rounded-2xl shadow-sm">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <Mail className="h-5 w-5 text-zinc-400 dark:text-zinc-500" />
                </div>
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  disabled={isLoading}
                  {...register("email")}
                  className={`block w-full pl-11 pr-4 py-3.5 bg-zinc-50/50 dark:bg-zinc-800/30 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 rounded-2xl border ${
                    errors.email
                      ? "border-red-400 focus:ring-red-400/40 focus:border-red-500"
                      : "border-zinc-200/80 dark:border-zinc-700 focus:ring-[#2F3A2E]/30 focus:border-[#2F3A2E] dark:focus:ring-[#a8c4a2]/30 dark:focus:border-[#a8c4a2]"
                  } focus:outline-none focus:ring-4 transition-all duration-200`}
                  placeholder="you@example.com"
                />
              </div>
              {errors.email && (
                <p className="text-xs text-red-600 dark:text-red-400 font-medium pl-1 animate-in fade-in duration-150">
                  {errors.email.message}
                </p>
              )}
            </div>
          </div>

          <div>
            <button
              type="submit"
              disabled={isLoading}
              className="group relative w-full flex justify-center py-4 px-4 border border-transparent text-sm font-semibold rounded-2xl text-white bg-[#2F3A2E] hover:bg-[#3d4d3c] focus:outline-none focus:ring-4 focus:ring-[#2F3A2E]/40 dark:focus:ring-[#a8c4a2]/30 transition-all duration-300 ease-out shadow-lg hover:shadow-[#2F3A2E]/25 active:scale-[0.98] disabled:opacity-70 disabled:cursor-not-allowed disabled:active:scale-100"
            >
              {isLoading ? (
                <span className="flex items-center gap-2">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  Envoi en cours…
                </span>
              ) : (
                <span className="flex items-center gap-2">
                  <RefreshCcw className="h-4 w-4" />
                  Renvoyer le lien de vérification
                </span>
              )}
            </button>
          </div>
        </form>

        <div className="text-center mt-6">
          <Link
            href={loginHref}
            className="inline-flex items-center gap-2 text-sm font-semibold text-[#2F3A2E] hover:text-[#3d4d3c] dark:text-[#a8c4a2] dark:hover:text-[#c2d9bc] transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            Retour à la connexion
          </Link>
        </div>
      </div>
    </div>
  );
}
