import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * The window toolbar lives in Layout; pages fill its title and action areas
 * through these slots, so each screen controls its own toolbar content.
 */
export interface ToolbarSlots {
  titleEl: HTMLElement | null;
  actionsEl: HTMLElement | null;
  statusEl: HTMLElement | null;
}

export const ToolbarContext = createContext<ToolbarSlots>({
  titleEl: null,
  actionsEl: null,
  statusEl: null,
});

/** Title and optional subtitle shown at the left of the window toolbar. */
export function ToolbarTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  const { titleEl } = useContext(ToolbarContext);
  if (!titleEl) return null;
  return createPortal(
    <>
      <span className="truncate text-[13px] font-bold leading-tight">{title}</span>
      {subtitle && (
        <span className="truncate text-[11px] leading-tight opacity-80">{subtitle}</span>
      )}
    </>,
    titleEl
  );
}

/** Buttons shown at the right of the window toolbar, before the search field. */
export function ToolbarActions({ children }: { children: ReactNode }) {
  const { actionsEl } = useContext(ToolbarContext);
  return actionsEl ? createPortal(children, actionsEl) : null;
}

/** Text shown at the left of the status bar at the bottom of the window. */
export function StatusText({ children }: { children: ReactNode }) {
  const { statusEl } = useContext(ToolbarContext);
  return statusEl ? createPortal(children, statusEl) : null;
}
