import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { ENVIRONMENT_LABELS, type Environment } from "@/types/connection";

const STYLES: Record<Environment, string> = {
  development: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  testing: "border-sky-500/40 bg-sky-500/10 text-sky-300",
  staging: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  production: "border-red-500/60 bg-red-500/15 text-red-300",
};

export function EnvironmentBadge({
  environment,
  className,
}: {
  environment: Environment;
  className?: string;
}) {
  return (
    <Badge variant="outline" className={cn("font-medium", STYLES[environment], className)}>
      {ENVIRONMENT_LABELS[environment]}
    </Badge>
  );
}
