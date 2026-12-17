"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Euro,
  Package,
  TrendingUp,
  Receipt,
  Banknote,
  Percent,
  Plus,
  Pencil,
  Trash2,
  Download,
  ChevronRight,
  Repeat,
  Wallet,
  Landmark,
  FileSpreadsheet,
  Printer,
  Trophy,
  Info,
} from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConfirm } from "@/components/ConfirmProvider";
import { deleteSalonExpense, setVariantCostPrice } from "@/actions/dashboard/gestion";
import { SalonExpenseModal } from "@/components/dashboard/gestion/SalonExpenseModal";
import { formatClientCount } from "@/lib/gestion/top-clients";

function formatEuro(value) {
  // `+ 0` turns a negated zero (−0, from "−charges" when there are none) into 0.
  return new Intl.NumberFormat("fr-BE", { style: "currency", currency: "EUR" }).format((value ?? 0) + 0);
}

function formatRate(value) {
  return value == null ? "—" : `${String(value).replace(".", ",")} %`;
}

function formatDate(value) {
  return new Date(value).toLocaleDateString("fr-BE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Europe/Brussels",
  });
}

function formatMonthKey(key) {
  const [year, month] = key.split("-").map(Number);
  const label = new Date(year, month - 1, 1).toLocaleDateString("fr-BE", { month: "long", year: "numeric" });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function formatMonthOf(value) {
  return new Date(value).toLocaleDateString("fr-BE", { month: "2-digit", year: "numeric", timeZone: "Europe/Brussels" });
}

function describePeriod(expense) {
  if (!expense.isRecurring) return formatDate(expense.date);
  const start = formatMonthOf(expense.date);
  return expense.endDate ? `${start} → ${formatMonthOf(expense.endDate)}` : `depuis ${start}`;
}

const KIND_BADGES = {
  EXACT: {
    label: "Exact",
    className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
  },
  ESTIMATE: {
    label: "Estimé",
    className: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  },
  STOCK_PURCHASE: {
    label: "Achat de stock",
    className: "bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300",
  },
};

/** « Exact » (green), « Estimé » (amber) or « Achat de stock » (blue) next to a salon charge. */
function KindBadge({ kind }) {
  const badge = KIND_BADGES[kind] ?? KIND_BADGES.EXACT;
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.className}`}
    >
      {badge.label}
    </span>
  );
}

function escapeCsv(value) {
  const text = String(value ?? "");
  return /[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Exports exactly the figures on screen — same payload, no second query. */
function downloadGestionCsv(data) {
  const { filters, summary, categories, months, expenses, cashExpenses } = data;
  const comparison = summary.periodComparison;
  const lines = [
    ["Gestion — Meri Beauty"],
    ["Période", `du ${filters.from} au ${filters.to}`],
    ["Catégorie", filters.categoryLabel],
    ["Exporté le", new Date().toLocaleString("fr-BE")],
    [],
    ["Synthèse", "Montant (€)"],
    ["Chiffre d'affaires TTC", summary.revenueTtc],
    ["TVA collectée", summary.revenueVat],
    ["Chiffre d'affaires HT", summary.revenueHt],
    ["Coût d'achat des produits vendus", -summary.costHt],
    ["Marge brute", summary.grossMarginHt],
    ["Charges du salon (HT)", -summary.chargesHt],
    ["  dont exactes", -summary.chargesExactHt],
    ["  dont estimées", -summary.chargesEstimatedHt],
    ["Achats de stock HT (non déduits)", summary.stockPurchasesHt],
    ["Dépenses de caisse", -summary.cashExpenses],
    ["Bénéfice net", summary.netProfitHt ?? ""],
    ...(comparison ? [
      [],
      ["TVA", "Montant (€)"],
      ["TVA reçue sur les ventes", summary.revenueVat],
      ...(data.revenueOrigins ? [
        ["  dont Caisse", data.revenueOrigins.caisse.vat],
        ["  dont Recettes", data.revenueOrigins.recettes.vat],
        ["  dont Factures", data.revenueOrigins.factures.vat],
      ] : []),
      ["TVA fournisseurs", -comparison.supplierVat],
      ["Solde TVA", comparison.vatBalance],
    ] : []),
    [],
    ["Origine du CA", "TTC (€)", "TVA (€)"],
    ["Caisse", data.revenueOrigins?.caisse.ttc ?? "", data.revenueOrigins?.caisse.vat ?? ""],
    ["Recettes", data.revenueOrigins?.recettes.ttc ?? "", data.revenueOrigins?.recettes.vat ?? ""],
    ["Factures", data.revenueOrigins?.factures.ttc ?? "", data.revenueOrigins?.factures.vat ?? ""],
    [],
    ["Par catégorie", "Écritures", "CA HT (€)", "Coût produits (€)", "Marge brute (€)", "Taux (%)"],
    ...categories.map((c) => [c.label, c.count, c.revenueHt, c.costHt, c.marginHt, c.marginRate ?? ""]),
    [],
    ["Meilleurs clients", "Catégorie", "Rang", "Email", "Nombre de fois", "Payé TTC (€)"],
    ...(data.topClients ?? []).flatMap((g) =>
      g.clients.map((c, i) => [c.name, g.label, i + 1, c.email ?? "", c.count, c.amountTtc])
    ),
    [],
    ["Par mois", "CA TTC (€)", "TVA (€)", "CA HT (€)", "Coût produits (€)", "Marge brute (€)", "Charges HT (€)", "Dépenses caisse (€)", "Bénéfice net (€)"],
    ...months.map((m) => [
      formatMonthKey(m.month),
      m.revenueTtc,
      m.revenueVat,
      m.revenueHt,
      m.costHt,
      m.grossMarginHt,
      m.chargesHt,
      m.cashExpenses,
      m.netProfitHt ?? "",
    ]),
    [],
    ["Charges du salon", "Type", "Nature", "Fournisseur", "Période", "Montant TTC (€)", "TVA (%)", "Montant TVA (€)", "Sur la période HT (€)", "Déduit du bénéfice"],
    ...expenses.map((e) => [
      e.label,
      e.categoryLabel,
      e.kindLabel,
      e.supplierName ?? "",
      describePeriod(e),
      e.amountTtc,
      e.vatRate,
      e.periodVat,
      e.periodAmountHt,
      e.deductible ? "Oui" : "Non (achat de stock)",
    ]),
    [],
    ["Dépenses de caisse", "Pièce", "Date", "Montant (€)"],
    ...cashExpenses.map((c) => [c.label, c.pieceNumber, formatDate(c.occurredAt), c.amount]),
  ];

  const BOM = "﻿";
  const csv = `${BOM}${lines.map((row) => row.map(escapeCsv).join(";")).join("\r\n")}\r\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `gestion-${filters.from}_${filters.to}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

const EXPORT_BUTTON =
  "inline-flex items-center gap-2 rounded-[7px] border border-stroke bg-white px-4 py-2 text-sm font-semibold text-gray-700 transition-colors hover:border-primary hover:text-primary dark:border-dark-3 dark:bg-gray-dark dark:text-dark-6";

const POSITIVE = "text-emerald-700 dark:text-emerald-400";
const NEGATIVE = "text-red-700 dark:text-red-400";

function signTint(value) {
  if (value == null) return "";
  return value < 0 ? NEGATIVE : POSITIVE;
}

export function GestionClient({ data }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [isRefreshing, startRefresh] = useTransition();
  const [modal, setModal] = useState({ open: false, expense: null });
  const [showCashExpenses, setShowCashExpenses] = useState(false);

  const { filters, summary, categories, months, expenses, cashExpenses, truncated, topClients } = data;
  const isWholeSalon = filters.category === "ALL";
  const comparison = summary.periodComparison;
  const origins = data.revenueOrigins;
  const period = new URLSearchParams({ from: filters.from, to: filters.to }).toString();
  // Excel / PDF are re-built server-side for exactly the period and category on screen.
  const topBy = filters.topBy === "count" ? "count" : "amount";
  const exportQuery = new URLSearchParams({ from: filters.from, to: filters.to, category: filters.category, topBy }).toString();

  function changeTopBy(next) {
    if (next === topBy) return;
    const params = new URLSearchParams({ from: filters.from, to: filters.to, category: filters.category, topBy: next });
    startRefresh(() => router.push(`/dashboard/gestion?${params.toString()}`, { scroll: false }));
  }
  const headline = isWholeSalon ? summary.netProfitHt : summary.grossMarginHt;
  // Real supplier side of the result: products sold + exact charges + till
  // expenses. Estimated charges have their own section; stock purchases are
  // never deducted. Ventes HT − this − estimées = bénéfice net.
  const suppliersHt = isWholeSalon
    ? Math.round((summary.costHt + summary.chargesExactHt + summary.cashExpenses) * 100) / 100
    : summary.costHt;

  async function handleDelete(expense) {
    const ok = await confirm(`Supprimer la charge « ${expense.label} » ? Elle ne sera plus déduite d'aucune période.`, {
      title: "Supprimer la charge",
      confirmLabel: "Supprimer",
      danger: true,
    });
    if (!ok) return;
    const result = await deleteSalonExpense(expense.id);
    if (!result.success) return toast.error(result.message);
    toast.success(result.message);
    startRefresh(() => router.refresh());
  }

  return (
    <div className="space-y-6 print:space-y-4">
      <div className="flex flex-wrap justify-end gap-2 print:hidden">
        <button
          type="button"
          onClick={() => setModal({ open: true, expense: null })}
          className="inline-flex items-center gap-2 rounded-[7px] bg-[#2f3a2e] px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#232b22]"
        >
          <Plus className="h-4 w-4" strokeWidth={2} />
          Ajouter une charge
        </button>
        <a
          href={`/api/gestion/export?${exportQuery}`}
          className={EXPORT_BUTTON}
        >
          <FileSpreadsheet className="h-4 w-4" strokeWidth={2} />
          Exporter Excel (.xlsx)
        </a>
        <button type="button" onClick={() => downloadGestionCsv(data)} className={EXPORT_BUTTON}>
          <Download className="h-4 w-4" strokeWidth={2} />
          Exporter CSV
        </button>
        <a
          href={`/api/gestion/pdf?${exportQuery}`}
          target="_blank"
          rel="noopener noreferrer"
          className={EXPORT_BUTTON}
        >
          <Printer className="h-4 w-4" strokeWidth={2} />
          Imprimer (PDF)
        </a>
      </div>

      {truncated && (
        <div
          role="alert"
          className="rounded-[10px] border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200"
        >
          Période trop large — seules les 5 000 premières recettes sont comptées. Réduisez la période pour un résultat
          exact.
        </div>
      )}

      {summary.itemsWithoutCost > 0 && (
        <div
          role="status"
          className="rounded-[10px] border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200"
        >
          <p>
            {summary.itemsWithoutCost} article{summary.itemsWithoutCost > 1 ? "s" : ""} vendu
            {summary.itemsWithoutCost > 1 ? "s" : ""} sans prix d&apos;achat renseigné : leur coût est compté à 0 €, la
            marge est donc surestimée. Complétez le prix d&apos;achat des produits ci-dessous — la marge se recalcule
            aussitôt, ventes passées comprises.
          </p>
          {summary.productsWithoutCost?.length > 0 && (
            <ul className="mt-2 divide-y divide-amber-200/70 rounded-md border border-amber-200 bg-white/60 dark:divide-amber-500/20 dark:border-amber-500/30 dark:bg-transparent">
              {summary.productsWithoutCost.map((product) => (
                <MissingCostRow key={product.variantId} product={product} onSaved={() => startRefresh(() => router.refresh())} />
              ))}
            </ul>
          )}
        </div>
      )}

      {/* ── Result ────────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-8 rounded-[10px] border border-stroke bg-white p-6 shadow-1 dark:border-dark-3 dark:bg-gray-dark dark:shadow-card lg:grid-cols-[minmax(0,28rem)_minmax(0,1fr)] print:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] print:gap-4 print:shadow-none">
        <div className="min-w-0">
        <p className="text-sm font-semibold uppercase tracking-wide text-gray-500 dark:text-dark-6">
          {isWholeSalon ? "Bénéfice net du salon (HT)" : `Marge brute — ${filters.categoryLabel} (HT)`}
        </p>
        <p className={`mt-1 text-4xl font-bold tabular-nums ${signTint(headline)}`}>{formatEuro(headline)}</p>
        <p className="mt-1 text-sm text-gray-500 dark:text-dark-6">
          du {formatDate(filters.from)} au {formatDate(filters.to)}
          {isWholeSalon && summary.netMarginRate != null && ` · ${formatRate(summary.netMarginRate)} du chiffre d'affaires`}
        </p>

        <div className="mt-5 space-y-5 text-sm sm:max-w-md">
          {/* ── Ventes: what clients paid (TTC) down to the HT base. The TVA
              is the State's money, not the salon's. */}
          <BreakdownSection title="Ventes">
            <BreakdownLine label="Chiffre d'affaires TTC (encaissé)" value={summary.revenueTtc} />
            {origins && (
              <div className="ml-1 space-y-1 border-l-2 border-stroke pb-1 pl-3 dark:border-dark-3">
                <OriginLine label="Caisse" origin={origins.caisse} href={`/dashboard/boutique/caisse?${period}`} />
                <OriginLine label="Recettes" origin={origins.recettes} href={`/dashboard/livre-de-recettes?${period}`} />
                <OriginLine label="Factures" origin={origins.factures} href={`/dashboard/factures?${period}`} />
              </div>
            )}
            <BreakdownLine label="TVA reçue sur les ventes" value={-summary.revenueVat} />
            {origins && (
              <div className="ml-1 space-y-1 border-l-2 border-stroke pb-1 pl-3 dark:border-dark-3">
                <VatOriginLine label="Caisse" vat={origins.caisse.vat} />
                <VatOriginLine label="Recettes" vat={origins.recettes.vat} />
                <VatOriginLine label="Factures" vat={origins.factures.vat} />
              </div>
            )}
            <BreakdownLine label="Ventes HT" value={summary.revenueHt} strong />
          </BreakdownSection>

          {/* ── Fournisseurs: real invoices only. Stock purchases and supplier
              TVA are shown for information, outside the HT total: stock is
              already in the cost of goods sold when it sells. */}
          <BreakdownSection title="Fournisseurs" subtitle="factures réelles">
            <BreakdownLine label="Coût d'achat des produits vendus" value={-summary.costHt} />
            {isWholeSalon && (
              <>
                <BreakdownLine label="Charges réelles (loyer, électricité…)" value={-summary.chargesExactHt} />
                {summary.cashExpenses !== 0 && (
                  <BreakdownLine label="Dépenses de caisse" value={-summary.cashExpenses} />
                )}
                <BreakdownLine label="Achats de stock (non déduits)" value={summary.stockPurchasesHt} info />
                {comparison && <BreakdownLine label="TVA fournisseurs" value={comparison.supplierVat} info />}
              </>
            )}
            <BreakdownLine label="Total fournisseurs HT" value={-suppliersHt} strong />
          </BreakdownSection>

          {isWholeSalon ? (
            <>
              <BreakdownSection title="Charges estimées">
                <BreakdownLine label="Charges estimées HT" value={-summary.chargesEstimatedHt} />
              </BreakdownSection>

              <dl className="grid grid-cols-1 gap-y-1.5 border-t-2 border-dark pt-2 dark:border-white/60">
                <BreakdownLine
                  label="Bénéfice net"
                  hint="ventes − fournisseurs − estimées"
                  value={summary.netProfitHt}
                  strong
                  bare
                />
                {comparison && <BreakdownLine label="Solde TVA" value={comparison.vatBalance} tone={false} />}
              </dl>
            </>
          ) : (
            <div className="space-y-1.5">
              <dl className="border-t-2 border-dark pt-2 dark:border-white/60">
                <BreakdownLine label="Marge brute" value={summary.grossMarginHt} strong bare />
              </dl>
              <p className="text-xs text-gray-400">
                Les charges du salon ne sont pas réparties par catégorie : choisissez « Toutes les catégories » pour
                voir le bénéfice net.
              </p>
            </div>
          )}
        </div>
        </div>

        <TopClients groups={topClients ?? []} topBy={topBy} onTopByChange={changeTopBy} pending={isRefreshing} />
      </div>

      {/* ── Summary cards ─────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 print:grid-cols-4 print:gap-2">
        {/* What the clients actually paid, TVA included — the figure that
            matches the Livre de recettes and the bank/till totals. */}
        <StatCard
          icon={<Wallet size={20} />}
          label="Chiffre d'affaires TTC"
          value={formatEuro(summary.revenueTtc)}
          note="Encaissé, TVA comprise"
        />
        <StatCard
          icon={<Landmark size={20} />}
          label="TVA collectée"
          value={formatEuro(summary.revenueVat)}
          note="Sur les ventes encaissées, remboursements déduits"
        />
        <StatCard
          icon={<Euro size={20} />}
          label="Chiffre d'affaires HT"
          value={formatEuro(summary.revenueHt)}
          note="TTC − TVA : la base de la marge"
        />
        <StatCard icon={<Package size={20} />} label="Coût des produits vendus" value={formatEuro(summary.costHt)} />
        <StatCard
          icon={<TrendingUp size={20} />}
          label="Marge brute"
          value={formatEuro(summary.grossMarginHt)}
          note={summary.grossMarginRate != null ? `${formatRate(summary.grossMarginRate)} du CA` : null}
        />
        <StatCard
          icon={<Receipt size={20} />}
          label="Charges du salon (HT)"
          value={formatEuro(summary.chargesHt)}
          note={`${formatEuro(summary.chargesTtc)} TTC`}
        />
        <StatCard icon={<Banknote size={20} />} label="Dépenses de caisse" value={formatEuro(summary.cashExpenses)} />
        <StatCard
          icon={<Percent size={20} />}
          label="Marge nette"
          value={isWholeSalon ? formatRate(summary.netMarginRate) : "—"}
        />
      </div>

      {/* ── By category ───────────────────────────────────────────────────── */}
      <Section title="Par catégorie" subtitle="Produits, rendez-vous, ateliers, formations, loyers staff…">
        {categories.length === 0 ? (
          <Empty>Aucune recette sur cette période.</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Catégorie</TableHead>
                <TableHead className="text-right">Écritures</TableHead>
                <TableHead className="text-right">CA HT</TableHead>
                <TableHead className="text-right">Coût produits</TableHead>
                <TableHead className="text-right">Marge brute</TableHead>
                <TableHead className="text-right">Taux</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {categories.map((cat) => (
                <TableRow key={cat.category}>
                  <TableCell className="font-medium">{cat.label}</TableCell>
                  <TableCell className="text-right tabular-nums">{cat.count}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(cat.revenueHt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{cat.costHt ? formatEuro(cat.costHt) : "—"}</TableCell>
                  <TableCell className={`text-right font-semibold tabular-nums ${signTint(cat.marginHt)}`}>
                    {formatEuro(cat.marginHt)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatRate(cat.marginRate)}</TableCell>
                </TableRow>
              ))}
              <TableRow className="border-t-2 border-stroke bg-neutral-50 font-semibold dark:border-dark-3 dark:bg-dark-2">
                <TableCell>Total</TableCell>
                <TableCell className="text-right tabular-nums">{categories.reduce((n, c) => n + c.count, 0)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatEuro(summary.revenueHt)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatEuro(summary.costHt)}</TableCell>
                <TableCell className={`text-right tabular-nums ${signTint(summary.grossMarginHt)}`}>
                  {formatEuro(summary.grossMarginHt)}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatRate(summary.grossMarginRate)}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        )}
      </Section>

      {/* ── By month ──────────────────────────────────────────────────────── */}
      <Section title="Par mois">
        {months.length === 0 ? (
          <Empty>Rien sur cette période.</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Mois</TableHead>
                <TableHead className="text-right">CA TTC</TableHead>
                <TableHead className="text-right">TVA</TableHead>
                <TableHead className="text-right">CA HT</TableHead>
                <TableHead className="text-right">Coût produits</TableHead>
                <TableHead className="text-right">Marge brute</TableHead>
                <TableHead className="text-right">Charges HT</TableHead>
                <TableHead className="text-right">Dépenses caisse</TableHead>
                <TableHead className="text-right">Bénéfice net</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {months.map((m) => (
                <TableRow key={m.month}>
                  <TableCell className="font-medium">{formatMonthKey(m.month)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(m.revenueTtc)}</TableCell>
                  <TableCell className="text-right tabular-nums text-gray-500 dark:text-dark-6">{formatEuro(m.revenueVat)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(m.revenueHt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(m.costHt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(m.grossMarginHt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(m.chargesHt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(m.cashExpenses)}</TableCell>
                  <TableCell className={`text-right font-semibold tabular-nums ${signTint(m.netProfitHt)}`}>
                    {m.netProfitHt == null ? "—" : formatEuro(m.netProfitHt)}
                  </TableCell>
                </TableRow>
              ))}
              {months.length > 1 && (
                <TableRow className="border-t-2 border-stroke bg-neutral-50 font-semibold dark:border-dark-3 dark:bg-dark-2">
                  <TableCell>Total</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(summary.revenueTtc)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(summary.revenueVat)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(summary.revenueHt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(summary.costHt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(summary.grossMarginHt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(summary.chargesHt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatEuro(summary.cashExpenses)}</TableCell>
                  <TableCell className={`text-right tabular-nums ${signTint(summary.netProfitHt)}`}>
                    {summary.netProfitHt == null ? "—" : formatEuro(summary.netProfitHt)}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
      </Section>

      {/* ── Salon charges ─────────────────────────────────────────────────── */}
      <Section
        title="Charges du salon"
        subtitle="Loyer, électricité, eau, internet… Une charge mensuelle est comptée en entier pour chaque mois de la période."
        action={
          <button
            type="button"
            onClick={() => setModal({ open: true, expense: null })}
            className="inline-flex items-center gap-1.5 rounded-[7px] border border-stroke px-3 py-1.5 text-sm font-semibold text-gray-600 hover:border-primary hover:text-primary dark:border-dark-3 dark:text-dark-6 print:hidden"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2} />
            Ajouter
          </button>
        }
      >
        {expenses.length === 0 ? (
          <Empty>Aucune charge sur cette période. Ajoutez le loyer, l&apos;électricité, l&apos;eau, internet…</Empty>
        ) : (
          <>
            <ExpenseTable
              title="Charges exactes"
              kind="EXACT"
              expenses={expenses.filter((e) => e.kind !== "ESTIMATE" && e.kind !== "STOCK_PURCHASE")}
              total={summary.chargesExactHt}
              emptyText="Aucune charge exacte sur cette période."
              onEdit={(expense) => setModal({ open: true, expense })}
              onDelete={handleDelete}
            />
            <ExpenseTable
              title="Charges estimées"
              kind="ESTIMATE"
              expenses={expenses.filter((e) => e.kind === "ESTIMATE")}
              total={summary.chargesEstimatedHt}
              emptyText="Aucune charge estimée sur cette période."
              onEdit={(expense) => setModal({ open: true, expense })}
              onDelete={handleDelete}
            />
            {expenses.some((e) => e.kind === "STOCK_PURCHASE") && (
              // Older « Achat de stock » entries (no longer offered): listed so they can be edited or deleted, never deducted.
              <ExpenseTable
                title="Achats de stock (anciennes saisies, non déduites)"
                kind="STOCK_PURCHASE"
                expenses={expenses.filter((e) => e.kind === "STOCK_PURCHASE")}
                total={summary.stockPurchasesHt}
                deducted={false}
                onEdit={(expense) => setModal({ open: true, expense })}
                onDelete={handleDelete}
              />
            )}
            <div className="flex items-center justify-between border-t-2 border-stroke bg-neutral-50 px-6 py-4 font-bold text-dark dark:border-dark-3 dark:bg-dark-2 dark:text-white">
              <span>Total des charges (exactes + estimées)</span>
              <span className={`tabular-nums ${summary.chargesHt ? NEGATIVE : ""}`}>
                {summary.chargesHt ? "−" : ""}
                {formatEuro(summary.chargesHt)}
              </span>
            </div>
          </>
        )}
      </Section>

      {/* ── Till expenses ─────────────────────────────────────────────────── */}
      <Section
        title={`Dépenses de caisse — ${formatEuro(summary.cashExpenses)}`}
        subtitle="Sorties « Dépense » enregistrées dans le Livre de caisse. Montant déduit en entier (pas de détail de TVA)."
        action={
          cashExpenses.length > 0 && (
            <button
              type="button"
              onClick={() => setShowCashExpenses((v) => !v)}
              className="inline-flex items-center gap-1 text-sm font-semibold text-gray-500 hover:text-primary dark:text-dark-6 print:hidden"
            >
              <ChevronRight size={15} className={`transition-transform ${showCashExpenses ? "rotate-90" : ""}`} />
              {showCashExpenses ? "Masquer" : `Voir (${cashExpenses.length})`}
            </button>
          )
        }
      >
        {cashExpenses.length === 0 ? (
          <Empty>Aucune dépense de caisse sur cette période.</Empty>
        ) : (
          showCashExpenses && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Pièce</TableHead>
                  <TableHead>Libellé</TableHead>
                  <TableHead className="text-right">Montant</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cashExpenses.map((movement) => (
                  <TableRow key={movement.id}>
                    <TableCell className="whitespace-nowrap tabular-nums">{formatDate(movement.occurredAt)}</TableCell>
                    <TableCell className="whitespace-nowrap text-gray-500 dark:text-dark-6">{movement.pieceNumber}</TableCell>
                    <TableCell>{movement.label}</TableCell>
                    <TableCell className={`text-right tabular-nums ${NEGATIVE}`}>−{formatEuro(movement.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )
        )}
      </Section>

      {modal.open && (
        <SalonExpenseModal
          expense={modal.expense}
          period={{ from: filters.from, to: filters.to }}
          onShowPeriod={(from, to) => {
            const params = new URLSearchParams({ from, to, category: filters.category, topBy });
            startRefresh(() => router.push(`/dashboard/gestion?${params.toString()}`, { scroll: false }));
          }}
          onClose={() => setModal({ open: false, expense: null })}
          onSaved={() => {
            setModal({ open: false, expense: null });
            startRefresh(() => router.refresh());
          }}
        />
      )}
    </div>
  );
}

/**
 * One product sold without a purchase price: the price is entered right here
 * (setVariantCostPrice) — a product deleted from the catalogue since has no
 * product page left to edit it from. « Fiche produit » only for live ones.
 */
function MissingCostRow({ product, onSaved }) {
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    const result = await setVariantCostPrice({ variantId: product.variantId, costPrice: value });
    setSaving(false);
    if (!result.success) return toast.error(result.message);
    toast.success(result.message);
    onSaved();
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2">
      <span className="min-w-0">
        <span className="font-semibold">{product.productName}</span>
        {product.variantName && <span> — {product.variantName}</span>}
        {product.productDeleted && (
          <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
            produit supprimé
          </span>
        )}
        <span className="block text-xs text-amber-700/80 dark:text-amber-200/70">
          {product.quantity} vendu{product.quantity > 1 ? "s" : ""}
          {product.orderNumbers.length > 0 &&
            ` · commande${product.orderNumbers.length > 1 ? "s" : ""} n° ${product.orderNumbers.join(", ")}`}
        </span>
      </span>
      <form onSubmit={save} className="flex shrink-0 flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor={`cost-${product.variantId}`}>
          Prix d&apos;achat HT de {product.productName}
        </label>
        <div className="relative">
          <input
            id={`cost-${product.variantId}`}
            type="number"
            inputMode="decimal"
            min="0.01"
            step="0.01"
            required
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="Prix d'achat HT"
            className="h-8 w-36 rounded-md border border-amber-300 bg-white pl-2.5 pr-6 text-sm text-dark outline-none focus:border-amber-500 dark:border-amber-500/40 dark:bg-dark-2 dark:text-white"
          />
          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-gray-400">€</span>
        </div>
        <button
          type="submit"
          disabled={saving || value === ""}
          className="inline-flex h-8 items-center rounded-md bg-[#2f3a2e] px-3 text-xs font-semibold text-white hover:bg-[#232b22] disabled:opacity-50"
        >
          {saving ? "Enregistrement…" : "Enregistrer"}
        </button>
        {product.productId && !product.productDeleted && (
          <Link
            href={`/dashboard/boutique/products/${product.productId}`}
            className="inline-flex h-8 items-center gap-1 rounded-md border border-amber-300 bg-white px-2.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-transparent dark:text-amber-200"
          >
            <Pencil className="h-3 w-3" strokeWidth={2} />
            Fiche produit
          </Link>
        )}
      </form>
    </li>
  );
}

/** Top clients per category, by what they paid over the period — for targeted promos. */
const TOP_BY_OPTIONS = [
  { value: "amount", label: "Montant" },
  { value: "count", label: "Nombre de fois" },
];

function TopClients({ groups, topBy, onTopByChange, pending }) {
  // One detail open at a time, keyed "CATEGORY:clientKey".
  const [openKey, setOpenKey] = useState(null);
  if (!groups.length) return null;
  return (
    <div className="min-w-0 border-t border-stroke pt-6 dark:border-dark-3 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0 print:border-l print:border-t-0 print:pl-4 print:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-gray-500 dark:text-dark-6">
          <Trophy className="h-4 w-4 print:hidden" strokeWidth={2} />
          Meilleurs clients par catégorie
        </p>
        <div
          role="radiogroup"
          aria-label="Classer les meilleurs clients par"
          className={`inline-flex rounded-[7px] border border-stroke p-0.5 text-xs font-semibold dark:border-dark-3 print:hidden ${
            pending ? "opacity-60" : ""
          }`}
        >
          {TOP_BY_OPTIONS.map((option) => {
            const active = topBy === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={pending}
                onClick={() => onTopByChange(option.value)}
                className={`rounded-[5px] px-2.5 py-1 transition-colors ${
                  active ? "bg-[#2f3a2e] text-white" : "text-gray-600 hover:text-primary dark:text-dark-6"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>
      <p className="mt-1 text-xs text-gray-400">
        Top 5 sur la période, classé par {topBy === "count" ? "nombre de fois" : "montant payé TTC"} (remboursements
        déduits). Cliquez sur ⓘ pour le détail.
      </p>

      <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2 print:grid-cols-3 print:gap-y-2">
        {groups.map((group) => (
          <div key={group.category} className="min-w-0 break-inside-avoid">
            <p className="mb-1.5 text-sm font-semibold text-dark dark:text-white">{group.label}</p>
            {group.clients.length === 0 ? (
              <p className="text-xs text-gray-400">Aucun client identifié.</p>
            ) : (
              <ol className="space-y-1 text-sm">
                {group.clients.map((client, index) => {
                  const detailKey = `${group.category}:${client.key}`;
                  const isOpen = openKey === detailKey;
                  return (
                    <li key={client.key}>
                      <div className="flex items-baseline gap-2">
                        <span className="w-4 shrink-0 text-xs font-semibold tabular-nums text-gray-400">{index + 1}.</span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1">
                            <span className="truncate text-gray-700 dark:text-dark-6" title={client.email ?? undefined}>
                              {client.name}
                            </span>
                            {client.visits?.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setOpenKey(isOpen ? null : detailKey)}
                                aria-expanded={isOpen}
                                aria-label={`Détail des ${formatClientCount(group.category, client.count)} de ${client.name}`}
                                title="Voir le détail"
                                className={`shrink-0 rounded-full p-0.5 transition-colors hover:text-primary print:hidden ${
                                  isOpen ? "text-primary" : "text-gray-400"
                                }`}
                              >
                                <Info className="h-3.5 w-3.5" strokeWidth={2} />
                              </button>
                            )}
                          </span>
                          {client.email && client.email !== client.name && (
                            <span className="block truncate text-xs text-gray-400">{client.email}</span>
                          )}
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block font-semibold tabular-nums text-dark dark:text-white">
                            {formatEuro(client.amountTtc)}
                          </span>
                          <span className="block text-xs tabular-nums text-gray-400">
                            {formatClientCount(group.category, client.count)}
                          </span>
                        </span>
                      </div>
                      {isOpen && (
                        <ul className="mb-1 ml-6 mt-1 divide-y divide-stroke rounded-md border border-stroke bg-gray-50 text-xs dark:divide-dark-3 dark:border-dark-3 dark:bg-dark-2 print:hidden">
                          {client.visits.map((visit) => (
                            <li key={visit.id} className="flex items-baseline gap-2 px-2.5 py-1.5">
                              <span className="shrink-0 tabular-nums text-gray-500 dark:text-dark-6">
                                {visit.paidAt ? formatDate(visit.paidAt) : "—"}
                              </span>
                              <span className="min-w-0 flex-1 truncate text-gray-700 dark:text-dark-6" title={visit.label ?? undefined}>
                                {visit.label ?? "—"}
                              </span>
                              <span className="shrink-0 font-semibold tabular-nums text-dark dark:text-white">
                                {formatEuro(visit.amountTtc)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** A titled group of the Résultat breakdown (Ventes, Fournisseurs, Charges estimées). */
function BreakdownSection({ title, subtitle = null, children }) {
  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-dark-6">
        {title}
        {subtitle && <span className="ml-1.5 font-normal normal-case tracking-normal text-gray-400">({subtitle})</span>}
      </p>
      <dl className="grid grid-cols-1 gap-y-1.5">{children}</dl>
    </div>
  );
}

/**
 * One line of the Résultat breakdown. `info` = shown for information but not
 * part of any total (muted, italic). `bare` = a strong line without its own
 * top border (the caller draws the separator).
 */
function BreakdownLine({ label, value, strong = false, hint = null, tone = true, info = false, bare = false }) {
  const style = strong
    ? `${bare ? "" : "border-t border-stroke pt-1.5 dark:border-dark-3"} font-semibold text-dark dark:text-white`
    : info
      ? "italic text-gray-400 dark:text-dark-6"
      : "text-gray-600 dark:text-dark-6";
  return (
    <div className={`flex items-baseline justify-between gap-6 ${style}`}>
      <dt>
        {label}
        {hint && <span className="ml-1.5 text-xs font-normal text-gray-400">({hint})</span>}
      </dt>
      <dd className={`shrink-0 tabular-nums ${strong && tone ? signTint(value) : ""}`}>{value == null ? "—" : formatEuro(value)}</dd>
    </div>
  );
}

/** One of Caisse / Recettes / Factures under the CA — each payment is in exactly one. */
function OriginLine({ label, origin, href }) {
  const showMethods = origin.methods.length > 1 || (origin.methods.length === 1 && label !== "Caisse");
  return (
    <div>
      <div className="flex items-baseline justify-between gap-6 text-gray-600 dark:text-dark-6">
        <dt>
          <Link href={href} className="hover:text-primary hover:underline">
            {label}
          </Link>
        </dt>
        <dd className="shrink-0 tabular-nums">{formatEuro(origin.ttc)}</dd>
      </div>
      {showMethods && (
        <dd className="text-xs text-gray-400">
          {origin.methods.map((m) => `${m.label} ${formatEuro(m.ttc)}`).join(" · ")}
        </dd>
      )}
    </div>
  );
}

/** The TVA received on one of Caisse / Recettes / Factures — the three add up to « TVA reçue sur les ventes ». */
function VatOriginLine({ label, vat }) {
  return (
    <div className="flex items-baseline justify-between gap-6 text-gray-600 dark:text-dark-6">
      <dt>{label}</dt>
      <dd className="shrink-0 tabular-nums">{formatEuro(-(vat ?? 0))}</dd>
    </div>
  );
}

/** One kind of salon charge (exactes / estimées) as its own table, closed by its total. */
function ExpenseTable({ title, kind, expenses, total, emptyText, deducted = true, onEdit, onDelete }) {
  return (
    <div className="border-b border-stroke last:border-b-0 dark:border-dark-3">
      <h3 className="flex items-center gap-2 px-6 pb-1 pt-4 text-sm font-bold text-dark dark:text-white">
        {title} <KindBadge kind={kind} />
        <span className="font-normal text-gray-400">({expenses.length})</span>
      </h3>
      {expenses.length === 0 ? (
        <p className="px-6 pb-4 pt-1 text-sm text-gray-400">{emptyText}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Type</TableHead>
              <TableHead>Libellé</TableHead>
              <TableHead>Date / période</TableHead>
              <TableHead className="text-right">Montant TTC</TableHead>
              <TableHead className="text-right">TVA</TableHead>
              <TableHead className="text-right">Montant TVA</TableHead>
              <TableHead className="text-right">Sur la période (HT)</TableHead>
              <TableHead className="w-20 print:hidden" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {expenses.map((expense) => (
              <TableRow key={expense.id}>
                <TableCell className="whitespace-nowrap font-medium">{expense.categoryLabel}</TableCell>
                <TableCell className="max-w-[280px]">
                  <span className="block truncate">{expense.label}</span>
                  {expense.supplierName && (
                    <span className="block truncate text-xs text-gray-500 dark:text-dark-6">
                      Fournisseur : {expense.supplierName}
                    </span>
                  )}
                  {expense.note && <span className="block truncate text-xs text-gray-400">{expense.note}</span>}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <span className="inline-flex items-center gap-1.5">
                    {expense.isRecurring && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[rgba(47,58,46,0.08)] px-2 py-0.5 text-[11px] font-semibold text-[#2f3a2e] dark:bg-[#FFFFFF1A] dark:text-white">
                        <Repeat size={11} />
                        Mensuel
                      </span>
                    )}
                    {describePeriod(expense)}
                  </span>
                  {expense.dueDate && (
                    <span className="block text-xs text-gray-500 dark:text-dark-6">
                      Échéance {formatDate(expense.dueDate)}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatEuro(expense.amountTtc)}
                  {expense.isRecurring && <span className="text-xs text-gray-400"> /mois</span>}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatRate(expense.vatRate)}
                </TableCell>
                <TableCell className="text-right tabular-nums text-gray-600 dark:text-dark-6" title="TVA payée sur la période (TTC − HT)">
                  {formatEuro(expense.periodVat ?? 0)}
                </TableCell>
                {expense.deductible ? (
                  <TableCell className={`text-right font-semibold tabular-nums ${NEGATIVE}`}>
                    −{formatEuro(expense.periodAmountHt)}
                  </TableCell>
                ) : (
                  // A stock purchase is not subtracted: plain grey, no minus.
                  <TableCell className="text-right tabular-nums text-gray-400" title="Non déduit du bénéfice">
                    {formatEuro(expense.periodAmountHt)}
                  </TableCell>
                )}
                <TableCell className="print:hidden">
                  <div className="flex justify-end gap-1">
                    <IconButton label="Modifier" onClick={() => onEdit(expense)}>
                      <Pencil size={15} />
                    </IconButton>
                    <IconButton label="Supprimer" danger onClick={() => onDelete(expense)}>
                      <Trash2 size={15} />
                    </IconButton>
                  </div>
                </TableCell>
              </TableRow>
            ))}
            <TableRow className="border-t-2 border-stroke bg-neutral-50 font-semibold dark:border-dark-3 dark:bg-dark-2">
              <TableCell colSpan={5}>Total {title.split(" (")[0].toLowerCase()}</TableCell>
              <TableCell className="text-right tabular-nums text-gray-600 dark:text-dark-6">
                {formatEuro(Math.round(expenses.reduce((sum, e) => sum + (e.periodVat ?? 0), 0) * 100) / 100)}
              </TableCell>
              {deducted ? (
                <TableCell className={`text-right tabular-nums ${total ? NEGATIVE : ""}`}>
                  {total ? "−" : ""}
                  {formatEuro(total)}
                </TableCell>
              ) : (
                <TableCell className="text-right tabular-nums text-gray-500 dark:text-dark-6">{formatEuro(total)}</TableCell>
              )}
              <TableCell className="print:hidden" />
            </TableRow>
          </TableBody>
        </Table>
      )}
    </div>
  );
}

function Section({ title, subtitle, action, children }) {
  return (
    <div className="rounded-[10px] border border-stroke bg-white shadow-1 dark:border-dark-3 dark:bg-gray-dark dark:shadow-card print:border-0 print:shadow-none">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-stroke px-6 py-4 dark:border-dark-3 print:px-0">
        <div>
          <h2 className="text-lg font-bold text-dark dark:text-white">{title}</h2>
          {subtitle && <p className="mt-0.5 text-sm text-gray-500 dark:text-dark-6">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

function Empty({ children }) {
  return <p className="px-6 py-10 text-center text-sm text-gray-400">{children}</p>;
}

function IconButton({ label, onClick, danger = false, children }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`rounded-md p-1.5 text-gray-400 transition-colors ${
        danger ? "hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10" : "hover:bg-neutral-100 hover:text-dark dark:hover:bg-dark-2 dark:hover:text-white"
      }`}
    >
      {children}
    </button>
  );
}

function StatCard({ icon, label, value, note }) {
  return (
    <div className="flex items-center gap-4 rounded-[10px] border border-stroke bg-white p-5 shadow-1 dark:border-dark-3 dark:bg-gray-dark dark:shadow-card print:gap-2 print:p-2 print:shadow-none">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[rgba(47,58,46,0.08)] text-[#2f3a2e] dark:bg-[#FFFFFF1A] dark:text-white print:hidden">
        {icon}
      </div>
      <div className="min-w-0">
        <p className="text-xl font-bold text-dark dark:text-white print:text-base">{value}</p>
        <p className="truncate text-sm text-gray-500 dark:text-dark-6">{label}</p>
        {note && <p className="text-xs text-gray-400">{note}</p>}
      </div>
    </div>
  );
}
