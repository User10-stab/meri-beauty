"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { StarIcon } from "./icons";

/**
 * Testimonials come from lib/reviews/get-public-reviews.js — real Review rows
 * written by customers after a COMPLETED appointment. They used to be a
 * hardcoded array of six invented 5-star quotes with stock portraits, which is
 * a misleading commercial practice under Book VI of the Belgian Code de droit
 * économique. Nothing renders until real reviews exist.
 *
 * Every review is shown, with or without a written comment. Tabs split them
 * by type (prestations, ateliers & événements, formations); the default tab
 * shows all of them, newest-first, with no selection on the rating.
 *
 * The cards drift continuously from left to right (a marquee) instead of
 * jumping one page of three at a time. The list is rendered twice and the
 * animation is reversed, so the loop runs rightwards and never ends.
 *
 * It deliberately does NOT honour prefers-reduced-motion: the salon asked for
 * a strip that always moves on its own. The only thing that stops it is
 * hovering or tabbing into it, which is there so a card can be read.
 */

const TYPE_LABELS = {
  APPOINTMENT: "Prestations",
  WORKSHOP: "Ateliers & événements",
  FORMATION: "Formations",
};
const TYPE_ORDER = ["APPOINTMENT", "WORKSHOP", "FORMATION"];

function useInView(options = {}) {
  const ref = useRef(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          observer.disconnect();
        }
      },
      { threshold: 0.15, ...options }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, inView];
}

function QuoteIcon({ className = "w-8 h-8" }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M11.3 6C9 6.9 7.5 9 7.5 11.2c0 .3 0 .5.1.8.3-.1.7-.2 1.1-.2 1.7 0 3 1.3 3 3s-1.3 3-3 3S5.5 16.5 5.5 15c0-4.4 2.6-8.1 6.6-9.6L11.3 6zm9 0c-2.3.9-3.8 3-3.8 5.2 0 .3 0 .5.1.8.3-.1.7-.2 1.1-.2 1.7 0 3 1.3 3 3s-1.3 3-3 3-3.2-1.3-3.2-2.8c0-4.4 2.6-8.1 6.6-9.6L20.3 6z" />
    </svg>
  );
}

export default function ClientReviews({ reviews = [] }) {
  const [headerRef, headerInView] = useInView();
  const [carouselRef, carouselInView] = useInView();
  const [typeFilter, setTypeFilter] = useState("ALL");

  const typeCounts = useMemo(() => {
    const counts = {};
    for (const r of reviews) counts[r.type] = (counts[r.type] ?? 0) + 1;
    return counts;
  }, [reviews]);

  const filtered = useMemo(
    () => (typeFilter === "ALL" ? reviews : reviews.filter((r) => r.type === typeFilter)),
    [reviews, typeFilter]
  );
  const average = filtered.length
    ? filtered.reduce((sum, r) => sum + r.rating, 0) / filtered.length
    : 0;

  // Below three reviews the duplicated row would be narrower than the screen
  // and the loop would show a gap, so those are laid out statically instead.
  const sliding = filtered.length >= 3;
  // Seconds per card, so the cards always travel at the same speed whatever
  // the list length — roughly 100 px/s, slow enough to read a card as it
  // passes but plainly moving at a glance.
  const marqueeDuration = filtered.length * 3.5;

  const chooseType = (type) => {
    setTypeFilter(type);
  };

  // Hooks above run unconditionally; the guard sits below them. An empty
  // section beats an invented one — on opening day there are no reviews yet.
  if (reviews.length === 0) return null;

  return (
    <section className="relative w-full overflow-hidden bg-cream">
      {/* Background decoration */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.03]"
        style={{
          backgroundImage:
            "repeating-linear-gradient(45deg,#b89664 0px,#b89664 1px,transparent 1px,transparent 60px)",
        }}
      />

      <div className="mx-auto max-w-[1400px] px-6 py-20 md:px-10 lg:px-14 lg:py-28">
        {/* Header */}
        <div
          ref={headerRef}
          className={`mb-16 text-center transition-all duration-700 ease-out ${
            headerInView ? "opacity-100 translate-y-0" : "opacity-0 translate-y-6"
          }`}
        >
          <div className="mb-5 inline-flex items-center gap-3">
            <span className="h-px w-8 bg-gold" />
            <span className="text-[10.5px] font-semibold uppercase tracking-[0.22em] text-gold">
              Avis Clients
            </span>
            <span className="h-px w-8 bg-gold" />
          </div>

          <h2 className="mb-6 text-[2rem] font-bold leading-[1.1] tracking-tight text-ink sm:text-[2.4rem] lg:text-[2.6rem]">
            Elles nous font{" "}
            <em className="font-light text-gold/80 not-italic">confiance.</em>
          </h2>

          {/* Art. VI.99/2 CDE requires stating how reviews are verified as
              genuine whenever a trader displays them. */}
          <p className="mx-auto max-w-2xl text-[13px] leading-relaxed text-ink/50">
            Tous les avis ci-dessous ont été déposés par des personnes
            ayant réellement effectué un rendez-vous, un atelier ou une formation au salon.
          </p>
        </div>

        {/* Tabs by type — « Tous » by default, so every review is shown. */}
        <div className="mb-10 flex flex-col items-center gap-5">
          <div className="flex flex-wrap justify-center gap-2" role="tablist" aria-label="Type de prestation">
            <TypeTab active={typeFilter === "ALL"} onClick={() => chooseType("ALL")} count={reviews.length}>
              Tous
            </TypeTab>
            {TYPE_ORDER.map((type) => (
              <TypeTab
                key={type}
                active={typeFilter === type}
                onClick={() => chooseType(type)}
                count={typeCounts[type] ?? 0}
              >
                {TYPE_LABELS[type]}
              </TypeTab>
            ))}
          </div>

          {filtered.length ? (
            <div className="flex items-center gap-2 text-ink">
              <StarIcon aria-hidden="true" className="h-4 w-4 text-gold" />
              <span className="text-[15px] font-semibold">
                {average.toFixed(1).replace(".", ",")}
              </span>
              <span className="text-[13px] text-ink/50">· {filtered.length} avis</span>
            </div>
          ) : null}
        </div>

        {/* Défilement continu */}
        <div
          ref={carouselRef}
          className={`transition-all duration-700 ease-out delay-200 ${
            carouselInView ? "opacity-100 translate-y-0" : "opacity-0 translate-y-8"
          }`}
        >
          {filtered.length === 0 ? (
            <div className="rounded-2xl bg-white p-10 text-center shadow-sm shadow-black/5">
              <p className="text-[14px] text-ink/60">Pas encore d'avis dans cette catégorie.</p>
              <button
                type="button"
                onClick={() => chooseType("ALL")}
                className="mt-4 text-[13px] font-semibold text-gold underline-offset-4 hover:underline"
              >
                Voir tous les avis
              </button>
            </div>
          ) : sliding ? (
            <div
              // A NAMED group: each ReviewCard is itself a `group`, and a plain
              // `group-hover:` matches any ancestor group — hovering anywhere
              // on the strip would otherwise fire every card's accent bar.
              className="group/marquee relative -mx-6 overflow-hidden md:-mx-10 lg:-mx-14"
            >
              {/* Both edges fade out, so cards appear and leave rather than
                  being cut off by the viewport. */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-0 z-10 w-12 bg-gradient-to-r from-cream to-transparent md:w-28"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 right-0 z-10 w-12 bg-gradient-to-l from-cream to-transparent md:w-28"
              />

              {/* The spacing is padding on each card, not a flex gap: the
                  animation shifts by exactly half the row, which only lines up
                  when every item occupies the same width, trailing gap
                  included. */}
              <div
                className="flex w-max py-2 animate-marquee [animation-direction:reverse] group-hover/marquee:[animation-play-state:paused] group-focus-within/marquee:[animation-play-state:paused]"
                style={{ animationDuration: `${marqueeDuration}s` }}
              >
                {[0, 1].map((copy) =>
                  filtered.map((review) => (
                    <div
                      key={`${copy}-${review.id}`}
                      // The second pass only exists to make the loop seamless.
                      aria-hidden={copy === 1 ? "true" : undefined}
                      className="w-[300px] shrink-0 pr-5 sm:w-[360px]"
                    >
                      <ReviewCard review={review} />
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="mx-auto grid max-w-3xl grid-cols-1 gap-5 sm:grid-cols-2">
              {filtered.map((review) => (
                <ReviewCard key={review.id} review={review} />
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function ReviewCard({ review }) {
  return (
    <article className="group relative flex flex-col gap-4 rounded-2xl bg-white p-7 shadow-sm shadow-black/5 transition-all duration-300 hover:-translate-y-1.5 hover:shadow-xl hover:shadow-gold/8">
      {/* Quote icon */}
      <div className="text-gold/20">
        <QuoteIcon className="h-7 w-7" />
      </div>

      {/* Review text — a rating left without a comment is still shown */}
      {review.review ? (
        <p className="flex-1 text-[14px] leading-[1.8] text-ink/60">
          "{review.review}"
        </p>
      ) : (
        <p className="flex-1 text-[13px] italic leading-[1.8] text-ink/40">
          Note laissée sans commentaire.
        </p>
      )}

      {/* Stars — always out of 5, so a 3-star review can't read as a 3-star max */}
      <div className="flex gap-1" aria-label={`${review.rating} sur 5`}>
        {Array.from({ length: 5 }).map((_, i) => (
          <StarIcon
            key={i}
            aria-hidden="true"
            className={`h-3.5 w-3.5 ${i < review.rating ? "text-gold" : "text-gold/20"}`}
          />
        ))}
      </div>

      {/* Author. Initials rather than a photo — the previous stock portraits
          depicted people who were never customers here. */}
      <div className="flex items-center gap-3 border-t border-black/5 pt-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-cream text-[13px] font-semibold text-gold">
          {review.name.charAt(0).toUpperCase()}
        </div>
        <div>
          <p className="text-[14px] font-semibold text-ink">{review.name}</p>
          {review.service ? (
            <p className="text-[11px] font-medium uppercase tracking-[0.10em] text-gold">
              {review.service}
            </p>
          ) : null}
        </div>
      </div>

      {/* Hover bottom accent */}
      <div className="absolute inset-x-6 bottom-0 h-[2px] origin-center scale-x-0 rounded-full bg-gradient-to-r from-gold/40 via-gold to-gold/40 transition-transform duration-300 group-hover:scale-x-100" />
    </article>
  );
}

function TypeTab({ active, onClick, count, children }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] font-medium transition-colors ${
        active
          ? "bg-ink text-white"
          : "bg-white text-ink/70 shadow-sm shadow-black/5 hover:text-ink"
      }`}
    >
      {children}
      <span
        className={`rounded-full px-2 py-0.5 text-[11px] ${
          active ? "bg-white/15 text-white" : "bg-cream text-ink/60"
        }`}
      >
        {count}
      </span>
    </button>
  );
}
