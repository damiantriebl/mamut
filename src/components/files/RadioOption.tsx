import { useId } from "react";
import { cn } from "@/lib/utils";

interface RadioOptionProps {
  name: string;
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export function RadioOption({
  name,
  label,
  description,
  checked,
  disabled,
  onSelect,
}: RadioOptionProps) {
  const id = useId();
  return (
    <div
      className={cn(
        "flex gap-2 rounded-md px-2 py-1.5",
        checked && "bg-accent",
        disabled && "opacity-50",
      )}
    >
      <input
        type="radio"
        id={id}
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
        aria-describedby={description && `${id}-description`}
        className="mt-0.5 h-4 w-4 shrink-0 accent-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      />
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm">
          {label}
        </label>
        {description && (
          <p id={`${id}-description`} className="text-xs text-muted-foreground">
            {description}
          </p>
        )}
      </div>
    </div>
  );
}
