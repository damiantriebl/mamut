import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface LoadingSpinnerProps {
  size?: "sm" | "md" | "lg";
  text?: string;
  className?: string;
}

const SIZES = {
  sm: { icon: "h-4 w-4", text: "text-xs" },
  md: { icon: "h-6 w-6", text: "text-sm" },
  lg: { icon: "h-8 w-8", text: "text-base" },
};

export default function LoadingSpinner({ size = "md", text, className }: LoadingSpinnerProps) {
  return (
    <div role="status" className={cn("flex items-center gap-2 text-muted-foreground", className)}>
      <Loader2 aria-hidden className={cn("animate-spin", SIZES[size].icon)} />
      {text ? (
        <span className={SIZES[size].text}>{text}</span>
      ) : (
        <span className="sr-only">Cargando</span>
      )}
    </div>
  );
}
