import { formatDuration, formatNumber } from "@/utils/format";

const tenths = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 });
const significant = (digits: number) =>
  new Intl.NumberFormat("es-AR", { maximumSignificantDigits: digits });
const norms = significant(4);
const shortTimes = significant(2);

/** De 0 a 1. "0 %" quiere decir ninguno y "100 %", todos. */
export const formatPercent = (ratio: number) => {
  if (ratio > 0 && ratio < 0.001) return "menos del 0,1\u00a0%";
  const rounded = Math.round(ratio * 1000) / 10;
  return `${tenths.format(ratio < 1 ? Math.min(rounded, 99.9) : rounded)}\u00a0%`;
};

export const formatNorm = (norm: number) => norms.format(norm);

export const formatMs = (ms: number) => {
  if (ms >= 1000) return formatDuration(ms);
  return `${ms < 10 ? shortTimes.format(ms) : formatNumber(Math.round(ms))} ms`;
};
