"use client";

import Link from "next/link";

/**
 * The drop-down under « Chiffre d'affaires TTC (encaissé) » on Gestion:
 * where the CA comes from.
 *
 * Two splits of the same total (see lib/gestion/build-gestion-report.js):
 *   columns — the document it is accounted in: Livre de recettes (no
 *             invoice) or Factures;
 *   rows    — how it was paid: Espèces — Livre de caisse (on a till
 *             session), Espèces — hors caisse, Carte, En ligne, Virement.
 * Every cell adds up to the CA; a cash sale with an invoice sits in the
 * Espèces row AND the Factures column, never twice.
 */

function formatEuro(value) {
  return new Intl.NumberFormat("fr-BE", { style: "currency", currency: "EUR" }).format((value ?? 0) + 0);
}

function Cell({ cell, strong = false }) {
  if (!cell || cell.count === 0) return <span className="text-gray-300 dark:text-dark-5">—</span>;
  return (
    <span className="inline-flex flex-col items-end">
      <span className={`tabular-nums ${strong ? "font-semibold text-dark dark:text-white" : ""}`}>{formatEuro(cell.ttc)}</span>
      <span className="text-[11px] tabular-nums text-gray-400">
        {formatEuro(cell.ht)} HT · {cell.count} paiement{cell.count > 1 ? "s" : ""}
      </span>
    </span>
  );
}

export function RevenueSourcesPanel({ sources, filters, revenueTtc }) {
  const period = new URLSearchParams({ from: filters.from, to: filters.to }).toString();
  const lines = sources?.lines ?? [];

  if (!lines.length) {
    return <p className="py-3 text-sm text-gray-500 dark:text-dark-6">Aucun paiement sur la période.</p>;
  }

  return (
    <div className="space-y-5">
      <div className="overflow-x-auto rounded-[8px] border border-stroke dark:border-dark-3">
        <table className="w-full min-w-[560px] text-sm">
          <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500 dark:bg-dark-2 dark:text-dark-6">
            <tr>
              <th className="px-4 py-2.5 text-left font-semibold">Moyen de paiement</th>
              <th className="px-4 py-2.5 text-right font-semibold">
                <Link href={`/dashboard/livre-de-recettes?${period}`} className="hover:text-primary hover:underline">
                  Livre de recettes
                </Link>
                <span className="block text-[10px] font-normal normal-case tracking-normal">sans facture</span>
              </th>
              <th className="px-4 py-2.5 text-right font-semibold">
                <Link href={`/dashboard/factures?${period}`} className="hover:text-primary hover:underline">
                  Factures
                </Link>
                <span className="block text-[10px] font-normal normal-case tracking-normal">avec facture</span>
              </th>
              <th className="px-4 py-2.5 text-right font-semibold">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stroke dark:divide-dark-3">
            {lines.map((line) => (
              <tr key={line.method} className="text-gray-600 dark:text-dark-6">
                <td className="px-4 py-2.5">
                  {line.method === "CASH" ? (
                    <Link href={`/dashboard/boutique/caisse?${period}`} className="hover:text-primary hover:underline">
                      {line.label}
                    </Link>
                  ) : (
                    line.label
                  )}
                </td>
                <td className="px-4 py-2.5 text-right">
                  <Cell cell={line.recettes} />
                </td>
                <td className="px-4 py-2.5 text-right">
                  <Cell cell={line.factures} />
                </td>
                <td className="px-4 py-2.5 text-right">
                  <Cell cell={line.total} strong />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t-2 border-stroke font-semibold text-dark dark:border-dark-3 dark:text-white">
            <tr>
              <td className="px-4 py-2.5">Total TTC</td>
              <td className="px-4 py-2.5 text-right">
                <Cell cell={sources.recettes} strong />
              </td>
              <td className="px-4 py-2.5 text-right">
                <Cell cell={sources.factures} strong />
              </td>
              <td className="px-4 py-2.5 text-right tabular-nums">{formatEuro(revenueTtc)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="-mt-3 space-y-1.5 text-xs text-gray-400">
        <p>
          « Espèces — Livre de caisse » correspond au Livre de caisse au centime ; « Espèces — hors caisse » sont des
          espèces du salon encaissées sans passer par la caisse. Une vente en espèces avec facture apparaît à la fois dans
          le Livre de caisse et dans les Factures — elle n&apos;est comptée qu&apos;une fois ici. Remboursements déduits.
        </p>
        <p>
          La colonne « Factures » est l&apos;argent <strong className="font-semibold">encaissé</strong> sur la période pour
          des ventes facturées. Elle ne correspond pas au total de la page Factures, qui additionne les factures{" "}
          <strong className="font-semibold">émises</strong> sur la période : celles pas encore payées (ex. loyers) y
          comptent, celles remboursées aussi, et les notes de crédit n&apos;y sont pas déduites. Un acompte payé avant
          l&apos;émission de sa facture est compté ici à sa date de paiement.
        </p>
      </div>
    </div>
  );
}

