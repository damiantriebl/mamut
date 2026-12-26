import { useId, type ReactNode } from "react";

interface SectionProps {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}

export function Section({ title, actions, children }: SectionProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="border-b px-3 py-3 last:border-b-0">
      <div className="mb-2 flex min-h-8 items-center gap-2">
        <h3 id={id} className="font-semibold">
          {title}
        </h3>
        {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
