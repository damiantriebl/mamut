import { Eye, EyeOff } from "lucide-react";
import { useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** Campo oculto por defecto, con un botón para verlo. `what` completa "Mostrar …". */
export function SecretInput({
  what,
  className,
  ...props
}: Omit<ComponentProps<"input">, "type" | "ref"> & { what: string }) {
  const [visible, setVisible] = useState(false);
  const label = `${visible ? "Ocultar" : "Mostrar"} ${what}`;
  const Icon = visible ? EyeOff : Eye;

  return (
    <div className="relative">
      <Input
        {...props}
        type={visible ? "text" : "password"}
        autoComplete="new-password"
        spellCheck={false}
        className={cn("pr-9 font-mono", className)}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="absolute right-1 top-1 h-7 w-7 text-muted-foreground"
        aria-label={label}
        title={label}
        onClick={() => setVisible(!visible)}
      >
        <Icon />
      </Button>
    </div>
  );
}
