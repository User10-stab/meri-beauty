import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { checkReservationReturn } from "@/lib/verify-email-link";
import VerifyEmailForm from "./verify-email-form";

export const metadata = {
  title: "Confirmer votre e-mail | Meri Beauty",
  description: "Confirmez votre adresse e-mail pour activer votre compte Meri Beauty.",
};

export default async function VerifyEmailPage({ searchParams }) {
  const session = await auth();

  if (session?.user?.emailVerified) {
    redirect("/dashboard");
  }

  const params = await searchParams;
  const token = params?.token || "";
  const deliveryFailed = params?.deliveryFailed === "1";
  const defaultEmail = typeof params?.email === "string" ? params.email : "";
  // sent=1: just registered, the link is on its way (spam reminder screen).
  const justSent = params?.sent === "1";
  // Forwarded to the "back to login" link only — normalized client-side.
  const callbackUrl = typeof params?.callbackUrl === "string" ? params.callbackUrl : "";

  if (token) {
    // Do not consume verification tokens during the GET render: mailbox link
    // scanners and security previews can fetch this page before the customer
    // ever sees it. The client form asks for an explicit click, then invokes
    // verifyEmail() as a POST-backed Server Action.
    //
    // Exception: reservation links carry a signed one-click marker (flow=r)
    // issued alongside the token. The marker is HMAC-bound to the return
    // path and expiry, so it cannot be forged or transplanted — and it is
    // only honoured by real browsers executing the auto-submit below, never
    // by a plain prefetch. Registration and checkout links have no marker
    // and keep the explicit-click behaviour exactly as before.
    let autoVerify = false;
    try {
      autoVerify =
        params?.flow === "r" &&
        checkReservationReturn(params?.ret, params?.exp, params?.sig);
    } catch {
      autoVerify = false;
    }
    return <VerifyEmailForm verificationToken={token} defaultEmail={defaultEmail} autoVerify={autoVerify} />;
  }

  const result = deliveryFailed
    ? {
        success: false,
        message: "Votre compte a bien été créé, mais l’e-mail de vérification n’a pas pu être envoyé. Vérifiez le service d’e-mail puis demandez un nouveau lien ci-dessous.",
      }
    : // No token: this is the "check your email / resend the link" page
      // (reached after signing up or from the login page) — not an error.
      { success: false, message: null };

  // Plain registration tokens have no resumeType — nothing further to do,
  // the form below shows its usual "verified, go sign in" card.
  if (!result.success || !result.resumeType || !result.resumeId) {
    return (
      <VerifyEmailForm
        success={result.success}
        message={result.message}
        defaultEmail={defaultEmail}
        justSent={justSent && !deliveryFailed}
        callbackUrl={callbackUrl}
      />
    );
  }

  // Checkout-issued token: verifyEmail() already tried to start payment
  // (credentials generated + resume attempted inline, using the userId it
  // resolved from the validated token — never a client-supplied one). If
  // that failed (e.g. a Stripe hiccup), the person is still verified — show
  // a manual retry instead of a dead end.
  return (
    <VerifyEmailForm
      success={true}
      message={result.message}
      redirectUrl={result.resumeSuccess ? result.resumeUrl : null}
      paymentFailed={!result.resumeSuccess}
      paymentFailedMessage={result.resumeMessage}
      resumeType={result.resumeType}
      resumeId={result.resumeId}
      resumeToken={result.resumeToken}
    />
  );
}
