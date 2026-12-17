"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { CalendarRange, Calendar, Info, RotateCcw, Tag } from "lucide-react";
import {
  RECETTES_METHODS,
  RECETTES_CATEGORIES,
  RECETTES_CATEGORY_LABELS,
  METHOD_LABELS,
} from "@/lib/livre-de-recettes/filters";
import { buildFilterQuery } from "@/lib/livre-de-recettes/filter-query";

const INPUT_CLASS =
  "rounded-[7px] border border-stroke bg-transparent px-3 py-2 text-sm outline-none focus:border-primary dark:border-dark-3 dark:bg-dark-2 dark:text-white";
const APPLY_DELAY_MS = 600;

/** A complete date (or month) the server will accept — not a year still being typed (« 0002 »). */
function isPlausible(value, type) {
  const pattern = type === "month" ? /^(\d{4})-(0[1-9]|1[0-2])$/ : /^(\d{4})-(\d{2})-(\d{2})$/;
  const match = pattern.exec(value ?? "");
  return Boolean(match) && Number(match[1]) >= 2000 && Number(match[1]) <= 2100;
}

/**
 * A date or month input that does not reload the page at every keystroke.
 * Typing a date in a native input fires a change for each digit — « 0002 »,
 * « 0020 », « 0202 », « 2025 » for the year — and the page used to reload for
 * each of them, jump, and overwrite what was being typed. Here the value is
 * kept locally and applied once it is a complete, plausible date: after a
 * short pause, on Enter or when the field loses focus. An unfinished value is
 * reverted on blur.
 */
function DateField({ id, type = "date", value, min, max, onApply }) {
  const [draft, setDraft] = useState(value);
  const timer = useRef(null);
  // Last value sent and not yet shown by the server: leaving the field while the page
  // reloads must not send the same change a second time.
  const sent = useRef(null);

  // The server answered (or another field changed the period): show what is really applied.
  useEffect(() => {
    setDraft(value);
    sent.current = null;
  }, [value]);
  useEffect(() => () => clearTimeout(timer.current), []);

  function apply(next) {
    clearTimeout(timer.current);
    if (isPlausible(next, type) && next !== value && next !== sent.current) {
      sent.current = next;
      onApply(next);
    }
  }

  return (
    <input
      id={id}
      type={type}
      value={draft}
      min={min}
      max={max}
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        clearTimeout(timer.current);
        if (isPlausible(next, type)) timer.current = setTimeout(() => apply(next), APPLY_DELAY_MS);
      }}
      onBlur={() => {
        if (isPlausible(draft, type)) apply(draft);
        else setDraft(value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") apply(draft);
      }}
      className={INPUT_CLASS}
    />
  );
}

const frDate = (iso) => iso.split("-").reverse().join("/");

/**
 * Date range, payment method and category filters for the Livre de recettes.
 * Also drives the Gestion page (`basePath`), which has no payment-method
 * filter (`showMethod={false}`) — a margin does not depend on how the
 * customer paid.
 *
 * Drives the URL rather than local state, so the server component re-runs the
 * query and re-computes the running balance for the new window: a filtered
 * journal is then a link someone can bookmark or paste to a colleague, and
 * the back button behaves.
 */
export function RecettesFilterBar({ filters, basePath = "/dashboard/livre-de-recettes", showMethod = true }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  const from = filters?.from ?? "";
  const to = filters?.to ?? "";
  const method = filters?.method ?? "ALL";
  const category = filters?.category ?? "ALL";

  function toDateOnlyString(date) {
    const year = date.getFullYear();
    const monthStr = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${monthStr}-${day}`;
  }

  /**
   * The two month pickers below double as both a single-month shortcut (pick
   * the same month in both) and a month-to-month range (pick a different
   * start and end month) — each just sets its own end of the from/to range
   * to that month's boundary, so picking one never resets the other.
   */
  function applyFromMonth(monthValue) {
    if (!monthValue) return;
    const [year, month] = monthValue.split("-").map(Number);
    setParams({ from: toDateOnlyString(new Date(year, month - 1, 1)) });
  }

  function applyToMonth(monthValue) {
    if (!monthValue) return;
    const [year, month] = monthValue.split("-").map(Number);
    const now = new Date();
    const isCurrentMonth = now.getFullYear() === year && now.getMonth() === month - 1;
    const lastDay = isCurrentMonth ? now : new Date(year, month, 0);
    setParams({ to: toDateOnlyString(lastDay) });
  }

  // The query of a change still being rendered by the server. Two quick changes (« Du » then
  // « Au ») used to be built from the URL on screen, so the second one dropped the first.
  const requested = useRef(null);
  const currentQuery = searchParams.toString();
  useEffect(() => {
    // Every change has been rendered (or the user went back/forward): the URL is the truth again.
    if (!pending || requested.current === currentQuery) requested.current = null;
  }, [pending, currentQuery]);

  function navigate(query) {
    requested.current = query;
    startTransition(() => {
      router.push(query ? `${basePath}?${query}` : basePath, { scroll: false });
    });
  }

  function setParams(next) {
    navigate(buildFilterQuery(requested.current ?? currentQuery, next));
  }

  const hasFilters = method !== "ALL" || category !== "ALL" || Boolean(searchParams.get("from")) || Boolean(searchParams.get("to"));
  // The server changed the period it was asked for (over 5 years, impossible date): say so instead of
  // silently showing other dates, which looked like the filter « not working ».
  const askedFrom = searchParams.get("from");
  const askedTo = searchParams.get("to");
  const adjusted = (askedFrom && askedFrom !== from) || (askedTo && askedTo !== to);

  return (
    <div className="space-y-2">
      <div
        className={`flex flex-wrap items-end gap-4 rounded-[10px] border border-stroke bg-white p-4 shadow-1 dark:border-dark-3 dark:bg-gray-dark dark:shadow-card ${
          pending ? "opacity-60" : ""
        }`}
      >
        <div>
          <label
            htmlFor="recettes-from"
            className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-dark-6"
          >
            <CalendarRange className="h-3.5 w-3.5" strokeWidth={2} />
            Du
          </label>
          <DateField id="recettes-from" value={from} onApply={(value) => setParams({ from: value })} />
        </div>

        <div>
          <label
            htmlFor="recettes-to"
            className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-dark-6"
          >
            <CalendarRange className="h-3.5 w-3.5" strokeWidth={2} />
            Au
          </label>
          <DateField id="recettes-to" value={to} onApply={(value) => setParams({ to: value })} />
        </div>

        <div>
          <label
            htmlFor="recettes-from-month"
            className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-dark-6"
          >
            <Calendar className="h-3.5 w-3.5" strokeWidth={2} />
            Du mois
          </label>
          <DateField id="recettes-from-month" type="month" value={from.slice(0, 7)} onApply={applyFromMonth} />
        </div>

        <div>
          <label
            htmlFor="recettes-to-month"
            className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-dark-6"
          >
            <Calendar className="h-3.5 w-3.5" strokeWidth={2} />
            Au mois
          </label>
          <DateField id="recettes-to-month" type="month" value={to.slice(0, 7)} onApply={applyToMonth} />
        </div>

        {showMethod && (
          <div>
            <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-dark-6">
              Moyen de paiement
            </span>
            <div className="flex flex-wrap gap-1.5">
              <FilterPill active={method === "ALL"} onClick={() => setParams({ method: "ALL" })}>
                Tous
              </FilterPill>
              {RECETTES_METHODS.map((value) => (
                <FilterPill key={value} active={method === value} onClick={() => setParams({ method: value })}>
                  {METHOD_LABELS[value] ?? value}
                </FilterPill>
              ))}
            </div>
          </div>
        )}

        <div className="min-w-[190px]">
          <label
            htmlFor="recettes-category"
            className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-dark-6"
          >
            <Tag className="h-3.5 w-3.5" strokeWidth={2} />
            Catégorie
          </label>
          <select
            id="recettes-category"
            value={category}
            onChange={(event) => setParams({ category: event.target.value })}
            className="w-full rounded-[7px] border border-stroke bg-transparent px-3 py-2 text-sm outline-none focus:border-primary dark:border-dark-3 dark:bg-dark-2 dark:text-white"
          >
            <option value="ALL">Toutes les catégories</option>
            {RECETTES_CATEGORIES.map((value) => (
              <option key={value} value={value}>
                {RECETTES_CATEGORY_LABELS[value] ?? value}
              </option>
            ))}
          </select>
        </div>

        {hasFilters && (
          <button
            type="button"
            onClick={() => navigate("")}
            className="inline-flex items-center gap-1.5 rounded-[7px] border border-stroke px-3 py-2 text-sm font-semibold text-gray-500 hover:border-primary hover:text-primary dark:border-dark-3 dark:text-dark-6"
          >
            <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
            Réinitialiser
          </button>
        )}
      </div>
      {adjusted && (
        <p className="flex items-start gap-2 rounded-[7px] bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300" role="status">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={2} />
          <span>
            La période demandée a été ajustée : elle est affichée du {frDate(from)} au {frDate(to)}. Une période
            peut couvrir 5 ans au plus, des dates inversées sont remises dans l’ordre et une date impossible est ignorée.
          </span>
        </p>
      )}
    </div>
  );
}

function FilterPill({ active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
        active
          ? "bg-[#2f3a2e] text-white"
          : "border border-stroke text-gray-500 hover:border-primary hover:text-primary dark:border-dark-3 dark:text-dark-6"
      }`}
    >
      {children}
    </button>
  );
}
