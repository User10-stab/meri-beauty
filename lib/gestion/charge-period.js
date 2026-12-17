/**
 * Where a salon charge shows on the Gestion page, used to warn when a charge is
 * saved outside the period on screen (e.g. an old invoice dated 2025).
 */

const frDay = (iso) => iso.split("-").reverse().join("/");
const monthName = (yearMonth) =>
  new Date(`${yearMonth}-01T12:00:00Z`).toLocaleDateString("fr-BE", { month: "long", year: "numeric", timeZone: "UTC" });

function monthRange(yearMonth) {
  const [year, month] = yearMonth.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${yearMonth}-01`, to: `${yearMonth}-${String(lastDay).padStart(2, "0")}` };
}

/**
 * Is a saved charge invisible in the period shown on the Gestion page?
 * Same rule as the report: a one-off charge counts on its date, a monthly one
 * from its start month to its end month. Returns what to tell the user, or null.
 *
 * @param {object} form  the modal's form ({ isRecurring, date, startMonth, endMonth })
 * @param {{ from: string, to: string }} period  YYYY-MM-DD
 */
export function chargeOutsidePeriod(form, period) {
  const shown = `du ${frDay(period.from)} au ${frDay(period.to)}`;
  if (!form.isRecurring) {
    if (!form.date || (form.date >= period.from && form.date <= period.to)) return null;
    const month = form.date.slice(0, 7);
    return {
      ...monthRange(month),
      monthLabel: monthName(month),
      description: `Elle est datée du ${frDay(form.date)} : elle n’apparaît pas dans la période affichée (${shown}).`,
    };
  }
  const start = form.startMonth;
  const end = form.endMonth || null;
  if (!start || (start <= period.to.slice(0, 7) && (!end || end >= period.from.slice(0, 7)))) return null;
  // A monthly charge outside the period: show its first month (or its last one if it already ended).
  const month = start > period.to.slice(0, 7) ? start : end;
  return {
    ...monthRange(month),
    monthLabel: monthName(month),
    description: start > period.to.slice(0, 7)
      ? `Elle commence en ${monthName(start)} : elle n’apparaît pas dans la période affichée (${shown}).`
      : `Elle s’est terminée en ${monthName(end)} : elle n’apparaît pas dans la période affichée (${shown}).`,
  };
}

