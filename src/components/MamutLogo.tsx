import drawing from "@/assets/mamut-geometrico.svg?raw";
import { cn } from "@/lib/utils";

/** La marca, del color del texto que la rodea. Es decorativa: el nombre va siempre al lado. */
export function MamutLogo({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block shrink-0 [&>svg]:h-full [&>svg]:w-full [&>svg]:fill-current",
        className,
      )}
      dangerouslySetInnerHTML={{ __html: drawing }}
    />
  );
}
