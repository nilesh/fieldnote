import { useThemeStore } from "@/stores/themeStore";

/** One row in a device settings list: label and description left, control right. */
export function SettingRow({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: React.ReactNode;
}) {
  const t = useThemeStore((s) => s.t);
  return (
    <div
      className="flex items-center justify-between gap-6 py-3"
      style={{ borderBottom: `1px solid ${t.bdL}` }}
    >
      <div className="min-w-0">
        <div className="text-[13px] font-medium">{label}</div>
        {description && (
          <div className="mt-0.5 text-[12px]" style={{ color: t.tx2 }}>
            {description}
          </div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** Scrollable page body for a device section, with a reading-width column. */
export function SectionBody({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex-1 overflow-y-auto px-8 py-5">
      <div className="mx-auto max-w-[640px]">{children}</div>
    </div>
  );
}

/** Inline error line shown under a section's controls. */
export function ErrorLine({ message }: { message: string | null }) {
  const t = useThemeStore((s) => s.t);
  if (!message) return null;
  return (
    <p role="alert" className="mt-3 select-text text-[12px]" style={{ color: t.err }}>
      {message}
    </p>
  );
}
