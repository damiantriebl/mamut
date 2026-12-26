import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { ColumnInfo } from "@/types/database";
import { fromDateTimeInput, toDateTimeInput, type EditorKind } from "./columns";

interface ValueInputProps {
  id?: string;
  column: ColumnInfo;
  kind: EditorKind;
  /** `null` deja el campo vacío y muestra `placeholder`. */
  value: string | null;
  placeholder: string;
  onChange: (value: string) => void;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}

const CONTROL = "h-8 px-2 font-mono text-xs md:text-xs";

/** Líneas que ocupa un texto, contando las que se parten por largo. */
const lineCount = (text: string) =>
  text.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 48)), 0);

export function ValueInput({
  column,
  kind,
  value,
  placeholder,
  onChange,
  ...field
}: ValueInputProps) {
  const text = value ?? "";

  if (kind === "boolean" || kind === "enum") {
    const options = kind === "enum" ? (column.enum_values ?? []) : ["true", "false"];
    return (
      // Por posición: Select no admite una opción vacía, y un enum puede tenerla.
      <Select
        value={value === null ? "" : String(options.indexOf(value))}
        // Dentro de un formulario, Radix también avisa con "" cuando el campo queda sin elegir.
        onValueChange={(index) => index !== "" && onChange(options[Number(index)])}
      >
        <SelectTrigger className={CONTROL} {...field}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option, i) => (
            <SelectItem key={option} value={String(i)} className="font-mono text-xs">
              {option}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  if (kind === "json" || kind === "text") {
    return (
      <Textarea
        className={cn(CONTROL, "h-auto min-h-8 resize-y py-1.5")}
        rows={Math.min(14, Math.max(kind === "json" ? 4 : 1, lineCount(text)))}
        spellCheck={false}
        value={text}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        {...field}
      />
    );
  }

  const isDateTime = kind === "datetime";
  return (
    <Input
      className={cn(CONTROL, "[color-scheme:dark]")}
      type={kind === "date" ? "date" : isDateTime ? "datetime-local" : "text"}
      step={isDateTime ? "0.001" : undefined}
      autoComplete="off"
      spellCheck={false}
      value={isDateTime ? toDateTimeInput(text) : text}
      placeholder={placeholder}
      onChange={(event) =>
        onChange(isDateTime ? fromDateTimeInput(event.target.value) : event.target.value)
      }
      {...field}
    />
  );
}
