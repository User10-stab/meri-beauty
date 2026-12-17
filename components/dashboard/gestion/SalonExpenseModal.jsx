"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { CheckCircle2, FileText, FileUp, X, Loader2 } from "lucide-react";
import { createSalonExpense, readSalonExpenseInvoicePdf, updateSalonExpense } from "@/actions/dashboard/gestion";
import {
  SALON_EXPENSE_CATEGORIES,
  SALON_EXPENSE_CATEGORY_LABELS,
  SALON_EXPENSE_VAT_RATES,
} from "@/lib/gestion/expenses";
import { calculateVatTotals } from "@/lib/tax-policy";
import { chargeOutsidePeriod } from "@/lib/gestion/charge-period";

function toDateInput(value) {
  if (!value) return "";
  return new Date(value).toLocaleDateString("en-CA", { timeZone: "Europe/Brussels" });
}

function toMonthInput(value) {
  return toDateInput(value).slice(0, 7);
}

function todayInput() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Brussels" });
}

// A lease is usually VAT-exempt; utilities carry the standard rate.
const DEFAULT_VAT = { RENT: 0, ELECTRICITY: 21, WATER: 6, INTERNET: 21, OTHER: 21 };

function emptyForm() {
  return {
    category: "RENT",
    label: SALON_EXPENSE_CATEGORY_LABELS.RENT,
    amountTtc: "",
    vatRate: DEFAULT_VAT.RENT,
    vatDeductionRate: "",
    isRecurring: true,
    date: todayInput(),
    dueDate: "",
    startMonth: todayInput().slice(0, 7),
    endMonth: "",
    kind: "EXACT",
    supplierName: "",
    note: "",
    imported: false,
  };
}

const KIND_OPTIONS = [
  {
    value: "EXACT",
    title: "Montant exact",
    hint: "Facture ou contrat connu",
    selectedClass: "border-emerald-500 bg-emerald-50 dark:bg-emerald-500/10",
  },
  {
    value: "ESTIMATE",
    title: "Montant estimé",
    hint: "Approximatif, pas sûr",
    selectedClass: "border-amber-400 bg-amber-50 dark:bg-amber-500/10",
  },
];

const inputClass =
  "mt-1.5 h-9 w-full rounded-lg border border-gray-200 bg-transparent px-3 text-sm text-gray-700 outline-none focus:border-[#2f3a2e] focus:ring-2 focus:ring-[#2f3a2e]/10 dark:border-dark-3 dark:bg-dark-2 dark:text-white";
const labelClass = "text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-dark-6";
const PDF_REVIEW_MESSAGES = {
  competing: "Plusieurs totaux TTC ont été trouvés. Vérifiez la facture avant de choisir.",
  inconsistent: "Les montants relevés ne permettent pas de confirmer le TTC. Vérifiez la facture.",
  partial: "Certaines pages n’ont pas pu être lues. Vérifiez les montants sur la facture.",
  uncertain: "L’IA n’est pas sûre de certains montants. Vérifiez-les sur la facture.",
  foreign_currency: "Cette facture semble être dans une autre devise que l’euro : le lecteur intégré ne la convertit pas. Saisissez le montant en euros débité par votre banque.",
};

// Why the AI reader was not used: the built-in reader filled the form instead.
const AI_FALLBACK_MESSAGES = {
  no_key: "Lecture IA non configurée (clé OpenAI manquante) : la facture a été lue par le lecteur intégré, moins fiable.",
  invalid_key: "La clé OpenAI est refusée : la facture a été lue par le lecteur intégré, moins fiable. Vérifiez la clé.",
  quota: "Le service IA est saturé ou le crédit OpenAI est épuisé : la facture a été lue par le lecteur intégré, moins fiable.",
  unavailable: "Le service IA ne répond pas pour le moment : la facture a été lue par le lecteur intégré, moins fiable. Vous pouvez réessayer plus tard.",
  unreadable: "L’IA n’a pas reconnu de facture dans ce PDF : il a été lu par le lecteur intégré.",
};

function AiFallbackNote({ reason }) {
  if (!AI_FALLBACK_MESSAGES[reason]) return null;
  return (
    <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
      {AI_FALLBACK_MESSAGES[reason]}
    </p>
  );
}

function formatEuro(value) {
  return new Intl.NumberFormat("fr-BE", { style: "currency", currency: "EUR" }).format(value ?? 0);
}

function formatAmount(value, currency) {
  return `${new Intl.NumberFormat("fr-BE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value))} ${currency}`;
}

/** A non-euro invoice: what was converted, at which ECB rate — or why it could not be. */
function CurrencyNote({ conversion }) {
  if (!conversion) return null;
  const { currency, originalTotal, rate, rateDate, amountEur } = conversion;
  if (!amountEur) {
    return (
      <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
        Facture en {currency} ({formatAmount(originalTotal, currency)}) : le taux de change n’a pas pu être obtenu.
        Saisissez le montant en euros débité par votre banque.
      </p>
    );
  }
  return (
    <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900 dark:bg-sky-500/10 dark:text-sky-200">
      Facture en {currency} : {formatAmount(originalTotal, currency)} = {formatEuro(Number(amountEur))} au taux BCE du{" "}
      {rateDate.split("-").reverse().join("/")} (1 EUR = {new Intl.NumberFormat("fr-BE", { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(rate)} {currency}).
      Si votre banque a débité un autre montant en euros, corrigez le montant.
    </p>
  );
}

// What the reader is doing, shown in turn while a PDF is read (it takes a few seconds).
const READING_STEPS = [
  "Ouverture du PDF…",
  "Lecture de la facture par l’IA…",
  "Repérage du fournisseur et des dates…",
  "Vérification des totaux HT, TVA et TTC…",
  "Conversion en euros si besoin…",
];

/**
 * The invoice PDF drop zone. It reacts as soon as a file is dragged over it
 * (glowing border, bouncing document), shows the reading in progress, then a
 * check mark or a shake. Every animation is motion-safe: a user who asked
 * their system for reduced motion gets the same states without movement.
 */
function InvoiceDropZone({ status, fileName, disabled, onFiles }) {
  const [dragging, setDragging] = useState(false);
  const [step, setStep] = useState(0);
  // dragenter/dragleave fire for every child element: count them to know when the file really left.
  const depth = useRef(0);
  const reading = status === "pending";

  useEffect(() => {
    if (!reading) return undefined;
    setStep(0);
    const timer = setInterval(() => setStep((current) => Math.min(current + 1, READING_STEPS.length - 1)), 2200);
    return () => clearInterval(timer);
  }, [reading]);

  const hasFiles = (event) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
  const active = dragging && !disabled;

  return (
    <label
      aria-busy={reading}
      className={[
        "group relative block overflow-hidden rounded-xl px-4 transition-all duration-300 ease-out",
        "focus-within:ring-2 focus-within:ring-[#2f3a2e]/30",
        reading ? "cursor-progress py-4" : disabled ? "cursor-not-allowed py-3" : "cursor-pointer py-3",
        active
          ? "scale-[1.02] bg-[#2f3a2e]/[0.06] motion-safe:animate-invoice-glow dark:bg-white/5"
          : reading
            ? "bg-neutral-50 dark:bg-dark-2"
            : "hover:bg-gray-50 hover:shadow-sm dark:hover:bg-dark-2",
        status === "error" && !active ? "motion-safe:animate-invoice-shake" : "",
      ].join(" ")}
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current += 1;
        setDragging(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? "none" : "copy";
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        depth.current = 0;
        setDragging(false);
        onFiles(event.dataTransfer.files);
      }}
    >
      {/* Border: dashed at rest, « marching » and dark while a file hovers over the zone. */}
      <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
        <rect
          x="1" y="1" rx="11" ry="11"
          style={{ width: "calc(100% - 2px)", height: "calc(100% - 2px)" }}
          fill="none"
          strokeWidth={active ? 2 : 1.5}
          strokeDasharray={reading ? "0" : "6 3"}
          className={[
            "transition-colors duration-300",
            active ? "stroke-[#2f3a2e] motion-safe:animate-invoice-march dark:stroke-white"
              : reading ? "stroke-[#2f3a2e]/25 dark:stroke-white/20"
                : status === "ready" ? "stroke-emerald-400"
                  : status === "error" ? "stroke-red-300"
                    : "stroke-gray-300 group-hover:stroke-gray-400 dark:stroke-dark-3",
          ].join(" ")}
        />
      </svg>

      <input
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        disabled={disabled}
        onChange={(event) => {
          onFiles(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />

      {reading ? (
        <span className="relative flex items-center gap-4" role="status">
          {/* A page being scanned. */}
          <span className="relative flex h-12 w-10 shrink-0 items-center justify-center rounded-md border border-[#2f3a2e]/20 bg-white shadow-sm dark:border-white/20 dark:bg-dark">
            <FileText size={20} className="text-[#2f3a2e]/70 dark:text-white/70" />
            <span className="absolute inset-x-1 top-[10%] h-0.5 rounded-full bg-emerald-500 shadow-[0_0_8px_2px_rgba(16,185,129,0.55)] motion-safe:animate-invoice-scan" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-gray-800 dark:text-white">{fileName}</span>
            <span key={step} className="mt-0.5 block text-xs text-gray-500 motion-safe:animate-invoice-fade dark:text-dark-6">
              {READING_STEPS[step]}
            </span>
            <span className="mt-2 block h-1 overflow-hidden rounded-full bg-[#2f3a2e]/10 dark:bg-white/10">
              <span className="block h-full w-2/5 rounded-full bg-gradient-to-r from-[#2f3a2e]/40 via-[#2f3a2e] to-[#2f3a2e]/40 motion-safe:animate-invoice-progress dark:from-white/40 dark:via-white dark:to-white/40" />
            </span>
          </span>
        </span>
      ) : (
        <span className="relative flex items-center gap-3 text-sm text-gray-700 dark:text-white">
          <span
            className={[
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors duration-300",
              active ? "bg-[#2f3a2e] text-white dark:bg-white dark:text-[#2f3a2e]"
                : status === "ready" ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10"
                  : "bg-gray-100 text-gray-600 group-hover:bg-gray-200 dark:bg-dark-2 dark:text-dark-6",
            ].join(" ")}
          >
            {active ? (
              <FileText size={18} className="motion-safe:animate-invoice-bob" />
            ) : status === "ready" ? (
              <CheckCircle2 key={fileName} size={18} className="motion-safe:animate-invoice-pop" />
            ) : (
              <FileUp size={18} className="transition-transform duration-300 group-hover:-translate-y-0.5" />
            )}
          </span>
          <span className="min-w-0">
            <span className="block font-medium">
              {active ? "Lâchez la facture ici" : status === "ready" ? "Facture lue — déposer une autre facture" : "Déposer ou choisir une facture PDF"}
            </span>
            <span className="block text-xs text-gray-500 dark:text-dark-6">
              {active ? "Elle sera lue automatiquement" : "PDF texte ou scanné · 5 Mo maximum"}
            </span>
          </span>
        </span>
      )}
    </label>
  );
}

/**
 * Add or edit one of the salon's running costs. A monthly charge (loyer,
 * abonnement internet…) is entered once and counts every month until its end
 * month; a one-off bill counts on its date.
 *
 * @param {{ expense: object|null, onClose: () => void, onSaved: () => void }} props
 */
export function SalonExpenseModal({ expense, period, onClose, onSaved, onShowPeriod }) {
  const isEditing = Boolean(expense);
  const [saving, startSaving] = useTransition();
  const [form, setForm] = useState(() => {
    if (!expense) return emptyForm();
    return {
      category: expense.category,
      label: expense.label,
      amountTtc: String(expense.amountTtc),
      vatRate: expense.vatRate,
      vatDeductionRate: expense.vatDeductionRate == null ? "" : String(expense.vatDeductionRate).replace(".", ","),
      isRecurring: expense.isRecurring,
      date: toDateInput(expense.date),
      dueDate: expense.dueDate ? new Date(expense.dueDate).toISOString().slice(0, 10) : "",
      startMonth: toMonthInput(expense.date),
      endMonth: expense.endDate ? toMonthInput(expense.endDate) : "",
      kind: expense.kind ?? "EXACT",
      supplierName: expense.supplierName ?? "",
      note: expense.note ?? "",
      imported: false,
    };
  });
  const [errors, setErrors] = useState({});
  const [pdf, setPdf] = useState(null);
  const readingPdf = pdf?.status === "pending";

  function set(patch) {
    setForm((current) => ({ ...current, ...patch }));
  }

  function changeCategory(category) {
    setForm((current) => {
      // Keep a label the user typed; replace only the default one.
      const labelIsDefault = !current.label || current.label === SALON_EXPENSE_CATEGORY_LABELS[current.category];
      return {
        ...current,
        category,
        label: labelIsDefault ? SALON_EXPENSE_CATEGORY_LABELS[category] : current.label,
        vatRate: current.imported ? current.vatRate : DEFAULT_VAT[category] ?? current.vatRate,
      };
    });
  }

  function changeKind(kind) {
    set({ kind });
  }

  async function importInvoice(files) {
    if (readingPdf || saving || !files?.length) return;
    if (files.length > 1) {
      setPdf({ status: "error", message: "Déposez une seule facture à la fois." });
      return;
    }
    const [file] = files;
    const body = new FormData();
    body.append("file", file);
    setPdf({ status: "pending", fileName: file.name });
    try {
      const result = await readSalonExpenseInvoicePdf(body);
      if (!result.success) {
        setPdf({ status: "error", message: result.message, aiFallback: result.aiFallback });
        return;
      }
      const { amountTtc, vatRate, supplierName, date, dueDate, note } = result.data;
      setForm((current) => {
        const hasDefaultLabel = current.label === SALON_EXPENSE_CATEGORY_LABELS[current.category];
        const category = current.category === "RENT" && hasDefaultLabel && current.isRecurring ? "OTHER" : current.category;
        // Replace only a note left by a previous import, never one the user typed.
        const noteIsImported = !current.note || current.note === current.importedNote;
        return {
          ...current,
          category,
          label: hasDefaultLabel ? (supplierName ?? SALON_EXPENSE_CATEGORY_LABELS[category]) : current.label,
          amountTtc: amountTtc?.replace(".", ",") ?? "",
          vatRate: vatRate ?? "",
          vatDeductionRate: "",
          supplierName: supplierName ?? "",
          date: date ?? "",
          dueDate: dueDate ?? "",
          note: noteIsImported ? (note ?? "") : current.note,
          importedNote: noteIsImported ? (note ?? "") : current.importedNote,
          isRecurring: false,
          imported: true,
        };
      });
      setErrors({});
      const missing = [
        [amountTtc, "montant TTC"], [vatRate, "TVA"], [supplierName, "fournisseur"],
        [date, "date de la facture"], [dueDate, "échéance"],
      ].filter(([value]) => value == null).map(([, field]) => field);
      setPdf({ status: "ready", fileName: file.name, missing, review: result.review });
    } catch {
      setPdf({ status: "error", message: "La lecture du PDF a échoué. Vous pouvez réessayer ou saisir la charge manuellement." });
    }
  }

  const amount = Number(String(form.amountTtc).replace(",", "."));
  const preview = Number.isFinite(amount) && amount > 0 && form.vatRate !== "" ? calculateVatTotals(amount, form.vatRate) : null;

  function handleSubmit(event) {
    event.preventDefault();
    if (saving || readingPdf) return;
    setErrors({});
    const payload = { ...form, amountTtc: String(form.amountTtc).replace(",", ".") };
    delete payload.imported;
    delete payload.importedNote;
    startSaving(async () => {
      const result = isEditing ? await updateSalonExpense(expense.id, payload) : await createSalonExpense(payload);
      if (result.success) {
        // A charge dated outside the period on screen is saved but not listed: say so, and offer its month.
        const outside = period ? chargeOutsidePeriod(form, period) : null;
        if (outside) {
          toast.success(result.message, {
            description: outside.description,
            duration: 12_000,
            action: onShowPeriod ? { label: `Voir ${outside.monthLabel}`, onClick: () => onShowPeriod(outside.from, outside.to) } : undefined,
          });
        } else {
          toast.success(result.message);
        }
        onSaved();
      } else {
        toast.error(result.message);
        if (result.errors) setErrors(result.errors);
      }
    });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="salon-expense-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm print:hidden"
      onClick={(event) => event.target === event.currentTarget && onClose()}
      // A PDF dropped just next to the zone must not make the browser open it (and lose the form).
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => event.preventDefault()}
    >
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-xl dark:bg-gray-dark">
        <div className="flex shrink-0 items-center justify-between px-6 pb-4 pt-6">
          <h2 id="salon-expense-title" className="text-base font-semibold text-gray-900 dark:text-white">
            {isEditing ? "Modifier la charge" : "Ajouter une charge"}
          </h2>
          <button type="button" onClick={onClose} aria-label="Fermer" className="text-gray-400 hover:text-gray-600">
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-col">
          <div className="min-h-0 space-y-4 overflow-y-auto px-6 pb-4">
            {!isEditing && (
              <div className="space-y-2">
                <InvoiceDropZone
                  status={pdf?.status ?? "idle"}
                  fileName={pdf?.fileName}
                  disabled={readingPdf || saving}
                  onFiles={(files) => void importInvoice(files)}
                />
                {pdf?.status === "error" && (
                  <div className="space-y-2">
                    <AiFallbackNote reason={pdf.aiFallback} />
                    <p className="text-sm text-red-600" role="alert">{pdf.message}</p>
                  </div>
                )}
                {pdf?.status === "ready" && (
                  <div className="space-y-2 break-words text-sm text-gray-600 dark:text-dark-6">
                    <AiFallbackNote reason={pdf.review?.aiFallback} />
                    <CurrencyNote conversion={pdf.review?.currency} />
                    <div role="status">
                      <p>{pdf.fileName} · {pdf.review?.ai ? "Lu par l’IA. " : pdf.review?.ocr ? "Lu par OCR. " : ""}Vérifiez les champs préremplis.</p>
                      {pdf.missing.length > 0 && <p>Champs à vérifier : {pdf.missing.join(", ")}.</p>}
                      {pdf.review?.reason && <p className="mt-1 font-medium">{PDF_REVIEW_MESSAGES[pdf.review.reason]}</p>}
                      {pdf.review?.vatMultiple && <p>Plusieurs taux de TVA ont été trouvés. Vérifiez la TVA avant d’ajouter la charge.</p>}
                      {pdf.review?.foreignTaxRate != null && (
                        <p>La facture applique une taxe de {String(pdf.review.foreignTaxRate).replace(".", ",")} %, qui n’est pas un taux belge : choisissez le taux de TVA.</p>
                      )}
                      {pdf.review?.currencyAssumed && <p>La devise n’est pas indiquée sur la facture : le montant est supposé en euros.</p>}                    </div>
                    {pdf.review?.candidates.length > 0 && (
                      <div className="rounded-lg border border-gray-200 px-3 py-2 dark:border-dark-3">
                        <p className="font-medium">
                          {pdf.review.verified ? "Total TTC vérifié avec le HT et la TVA" : "Montant repéré sur la facture"}
                        </p>
                        <ul className="mt-1 space-y-2">
                          {pdf.review.candidates.map(({ amountTtc, source, page }) => (
                            <li key={amountTtc} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                              <span>Page {page} · {source}</span>
                              {pdf.review.reason && (
                                <button
                                  type="button"
                                  onClick={() => set({ amountTtc: amountTtc.replace(".", ",") })}
                                  className="rounded-md border border-gray-200 px-2 py-1 text-xs font-medium hover:bg-gray-50 dark:border-dark-3 dark:hover:bg-dark-2"
                                >
                                  Utiliser {formatEuro(Number(amountTtc))}
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            <fieldset disabled={readingPdf || saving} className="min-w-0 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="expense-category" className={labelClass}>
                    Type <span className="text-red-400">*</span>
                  </label>
                  <select
                    id="expense-category"
                    value={form.category}
                    onChange={(event) => changeCategory(event.target.value)}
                    className={inputClass}
                  >
                    {SALON_EXPENSE_CATEGORIES.map((value) => (
                      <option key={value} value={value}>
                        {SALON_EXPENSE_CATEGORY_LABELS[value]}
                      </option>
                    ))}
                  </select>
                  {errors.category && <p className="mt-1 text-xs font-medium text-red-600">{errors.category}</p>}
                </div>

                <div>
                  <label htmlFor="expense-label" className={labelClass}>
                    Libellé <span className="text-red-400">*</span>
                  </label>
                  <input
                    id="expense-label"
                    type="text"
                    value={form.label}
                    maxLength={200}
                    onChange={(event) => set({ label: event.target.value })}
                    placeholder="Ex. Engie — facture de septembre"
                    className={inputClass}
                  />
                  {errors.label && <p className="mt-1 text-xs font-medium text-red-600">{errors.label}</p>}
                </div>

                <div>
                  <label htmlFor="expense-amount" className={labelClass}>
                    Montant TTC (€) <span className="text-red-400">*</span>
                  </label>
                  <input
                    id="expense-amount"
                    type="text"
                    inputMode="decimal"
                    value={form.amountTtc}
                    onChange={(event) => set({ amountTtc: event.target.value })}
                    placeholder="0,00"
                    className={inputClass}
                  />
                  {errors.amountTtc && <p className="mt-1 text-xs font-medium text-red-600">{errors.amountTtc}</p>}
                </div>

                <div>
                  <label htmlFor="expense-vat" className={labelClass}>
                    TVA
                  </label>
                  <select
                    id="expense-vat"
                    value={form.vatRate}
                    onChange={(event) => set({ vatRate: Number(event.target.value) })}
                    className={inputClass}
                    required
                  >
                    <option value="" disabled>Choisir un taux</option>
                    {SALON_EXPENSE_VAT_RATES.map((value) => (
                      <option key={value} value={value}>
                        {value} %
                      </option>
                    ))}
                  </select>
                  {errors.vatRate && <p className="mt-1 text-xs font-medium text-red-600">{errors.vatRate}</p>}
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="expense-supplier" className={labelClass}>Fournisseur (optionnel)</label>
                  <input
                    id="expense-supplier"
                    type="text"
                    value={form.supplierName}
                    maxLength={200}
                    onChange={(event) => set({ supplierName: event.target.value })}
                    className={inputClass}
                  />
                  {errors.supplierName && <p className="mt-1 text-xs font-medium text-red-600">{errors.supplierName}</p>}
                </div>
              </div>

              <fieldset>
                <legend className={labelClass}>Nature de la charge</legend>
                <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {KIND_OPTIONS.map((option) => {
                    const selected = form.kind === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => changeKind(option.value)}
                        className={`rounded-lg border px-3 py-2 text-left transition ${
                          selected ? option.selectedClass : "border-gray-200 hover:border-gray-300 dark:border-dark-3"
                        }`}
                      >
                        <span className="block text-sm font-semibold text-gray-800 dark:text-white">{option.title}</span>
                        <span className="block text-xs text-gray-500 dark:text-dark-6">{option.hint}</span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              {form.kind !== "ESTIMATE" && form.vatRate > 0 && (
                <div>
                  <label htmlFor="expense-vat-deduction" className={labelClass}>Part de TVA récupérable (%)</label>
                  <input
                    id="expense-vat-deduction"
                    type="text"
                    inputMode="decimal"
                    value={form.vatDeductionRate}
                    onChange={(event) => set({ vatDeductionRate: event.target.value })}
                    className={inputClass}
                    placeholder="À confirmer"
                    aria-describedby="expense-vat-deduction-hint"
                    aria-invalid={Boolean(errors.vatDeductionRate)}
                  />
                  <p id="expense-vat-deduction-hint" className="mt-1 text-xs text-gray-500 dark:text-dark-6">
                    100 % si la TVA est entièrement récupérable, 0 % si elle ne l’est pas. Laissez vide si la part reste à confirmer.
                  </p>
                  {errors.vatDeductionRate && <p className="mt-1 text-xs font-medium text-red-600">{errors.vatDeductionRate}</p>}
                </div>
              )}

              {preview && (
                <p className="rounded-lg bg-neutral-50 px-3 py-2 text-xs text-gray-600 dark:bg-dark-2 dark:text-dark-6">
                  HT {formatEuro(preview.totalExclVat)} · TVA {formatEuro(preview.vatAmount)} · TTC{" "}
                  {formatEuro(preview.totalInclVat)} — la marge est calculée sur le montant HT.
                </p>
              )}

              <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-white">
                <input
                  type="checkbox"
                  checked={form.isRecurring}
                  onChange={(event) => set({ isRecurring: event.target.checked })}
                />
                Charge mensuelle (revient chaque mois)
              </label>

              {form.isRecurring ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="expense-start-month" className={labelClass}>
                      À partir du mois <span className="text-red-400">*</span>
                    </label>
                    <input
                      id="expense-start-month"
                      type="month"
                      value={form.startMonth}
                      onChange={(event) => set({ startMonth: event.target.value })}
                      className={inputClass}
                    />
                    {errors.startMonth && <p className="mt-1 text-xs font-medium text-red-600">{errors.startMonth}</p>}
                  </div>
                  <div>
                    <label htmlFor="expense-end-month" className={labelClass}>
                      Jusqu&apos;au mois (optionnel)
                    </label>
                    <input
                      id="expense-end-month"
                      type="month"
                      value={form.endMonth}
                      min={form.startMonth || undefined}
                      onChange={(event) => set({ endMonth: event.target.value })}
                      className={inputClass}
                    />
                    {errors.endMonth && <p className="mt-1 text-xs font-medium text-red-600">{errors.endMonth}</p>}
                    <p className="mt-1 text-xs text-gray-400">Vide = toujours en cours.</p>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="expense-date" className={labelClass}>
                      Date de la facture <span className="text-red-400">*</span>
                    </label>
                    <input
                      id="expense-date"
                      type="date"
                      value={form.date}
                      onChange={(event) => set({ date: event.target.value })}
                      className={inputClass}
                    />
                    {errors.date && <p className="mt-1 text-xs font-medium text-red-600">{errors.date}</p>}
                  </div>
                  <div>
                    <label htmlFor="expense-due-date" className={labelClass}>Échéance (optionnelle)</label>
                    <input
                      id="expense-due-date"
                      type="date"
                      value={form.dueDate}
                      onChange={(event) => set({ dueDate: event.target.value })}
                      className={inputClass}
                    />
                    {errors.dueDate && <p className="mt-1 text-xs font-medium text-red-600">{errors.dueDate}</p>}
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="expense-note" className={labelClass}>
                  Note
                </label>
                <textarea
                  id="expense-note"
                  value={form.note}
                  maxLength={500}
                  rows={2}
                  onChange={(event) => set({ note: event.target.value })}
                  className="mt-1.5 w-full rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm text-gray-700 outline-none focus:border-[#2f3a2e] focus:ring-2 focus:ring-[#2f3a2e]/10 dark:border-dark-3 dark:bg-dark-2 dark:text-white"
                />
                {errors.note && <p className="mt-1 text-xs font-medium text-red-600">{errors.note}</p>}
              </div>
            </fieldset>

          </div>
          <div className="flex shrink-0 justify-end gap-3 border-t border-gray-100 px-6 py-4 dark:border-dark-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-dark-3 dark:bg-dark-2 dark:text-white"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={saving || readingPdf}
              className="inline-flex items-center gap-2 rounded-lg bg-[#2f3a2e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#232b22] disabled:opacity-60"
            >
              {saving && <Loader2 size={15} className="animate-spin" />}
              {isEditing ? "Enregistrer" : "Ajouter"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
