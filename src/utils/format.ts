const numbers = new Intl.NumberFormat("es-AR");
const relative = new Intl.RelativeTimeFormat("es", { numeric: "auto" });

export const formatNumber = (n: number) => numbers.format(n);

/** "1 fila", "2.500 filas" */
export const plural = (n: number, one: string, many = `${one}s`) =>
  `${formatNumber(n)} ${n === 1 ? one : many}`;

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toLocaleString("es-AR", { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

export function formatDuration(ms: number): string {
  return ms < 1000
    ? `${ms} ms`
    : `${(ms / 1000).toLocaleString("es-AR", { maximumFractionDigits: 1 })} s`;
}

/** "hace 2 horas", "ayer" */
export function formatRelative(date: string, now = Date.now()): string {
  const seconds = (new Date(date).getTime() - now) / 1000;
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return "recién";
}

/**
 * Indenta JSON tocando solo los espacios. `JSON.parse` + `JSON.stringify`
 * redondearía los números que no entran en un `number`.
 */
export function formatJson(text: string): string {
  let out = "";
  let depth = 0;
  let inString = false;
  const newLine = () => "\n" + "  ".repeat(depth);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (/\s/.test(c)) {
      continue;
    } else if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      const next = text.slice(i + 1).match(/^\s*(.)/)?.[1];
      if (next === close) {
        out += c + close;
        i = text.indexOf(close, i);
      } else {
        depth++;
        out += c + newLine();
      }
    } else if (c === "}" || c === "]") {
      depth = Math.max(0, depth - 1);
      out += newLine() + c;
    } else if (c === ",") {
      out += c + newLine();
    } else if (c === ":") {
      out += ": ";
    } else {
      out += c;
    }
  }
  return out;
}
