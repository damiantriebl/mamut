import { AlertCircle, AlertTriangle, CheckCircle2, Info } from "lucide-react";
import type { Finding, Severity } from "./findings";
import { Section } from "./Section";

const SEVERITIES: Record<Severity, { label: string; icon: typeof Info; color: string }> = {
  serious: { label: "Grave", icon: AlertCircle, color: "text-red-400" },
  warning: { label: "Para revisar", icon: AlertTriangle, color: "text-amber-400" },
  info: { label: "Para saber", icon: Info, color: "text-muted-foreground" },
};

interface FindingsSectionProps {
  findings: Finding[];
  /** Lo que todavía no se pudo mirar; `null` si se miró todo. */
  pending: string | null;
}

export function FindingsSection({ findings, pending }: FindingsSectionProps) {
  return (
    <Section title="Hallazgos">
      {findings.length > 0 && (
        <ul className="max-w-3xl space-y-3">
          {findings.map(({ severity, title, meaning, action }) => {
            const { label, icon: Icon, color } = SEVERITIES[severity];
            return (
              <li key={title} className="flex gap-2">
                <Icon aria-hidden className={`mt-0.5 h-4 w-4 shrink-0 ${color}`} />
                <div className="min-w-0 break-words">
                  <p className="font-medium">
                    <span className={color}>{label}:</span> {title}
                  </p>
                  <p className="text-xs text-muted-foreground">{meaning}</p>
                  <p className="text-xs">{action}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div role="status">
        {pending ? (
          <p className={`text-xs text-muted-foreground ${findings.length > 0 ? "mt-3" : ""}`}>
            {pending}
          </p>
        ) : (
          findings.length === 0 && (
            <p className="flex items-center gap-2">
              <CheckCircle2 aria-hidden className="h-4 w-4 shrink-0 text-emerald-400" />
              Está todo bien: no hay problemas en los datos ni en los índices.
            </p>
          )
        )}
      </div>
    </Section>
  );
}
