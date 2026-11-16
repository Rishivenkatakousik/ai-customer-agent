import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";

export type Option<T extends string> = { value: T; label: string };

/** A styled native <select>: accessible, works on every device, ideal for filters. */
export function NativeSelect<T extends string>({
  value,
  onChange,
  options,
  className,
  ...props
}: Omit<React.ComponentProps<"select">, "onChange" | "value"> & {
  value: T;
  onChange: (value: T) => void;
  options: Option<T>[];
}) {
  return (
    <div className={cn("relative inline-flex", className)}>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
        className="h-8 w-full appearance-none rounded-lg border border-input bg-background py-1 pr-8 pl-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30"
        {...props}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-muted-foreground" />
    </div>
  );
}
