import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from "lucide-react";
import { Button } from "./button";

export function useSidebar(defaultWidth: number) {
  const id = useId();
  const [open, setOpen] = useState(true);
  const [width, resize] = useState(defaultWidth);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  // Follow the trigger between headings only when the user toggles the panel.
  useLayoutEffect(() => {
    if (restoreFocus.current) {
      trigger.current?.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
  }, [open]);
  function toggle() {
    restoreFocus.current = true;
    setOpen((visible) => !visible);
  }
  return { id, open, setOpen, width, resize, trigger, toggle };
}

type SidebarState = ReturnType<typeof useSidebar>;

export function Sidebar({ sidebar, children }: { sidebar: SidebarState; children: ReactNode }) {
  return (
    <div
      id={sidebar.id}
      data-slot="sidebar"
      hidden={!sidebar.open}
      className="relative min-h-0 shrink-0"
      style={{ width: sidebar.width }}
    >
      {children}
    </div>
  );
}

export function SidebarTrigger({
  sidebar,
  side,
  label,
}: {
  sidebar: SidebarState;
  side: "left" | "right";
  label: string;
}) {
  const [Close, Open] =
    side === "left" ? [PanelLeftClose, PanelLeftOpen] : [PanelRightClose, PanelRightOpen];
  return (
    <Button
      ref={sidebar.trigger}
      data-slot="sidebar-trigger"
      label={`${sidebar.open ? "Collapse" : "Expand"} ${label} panel`}
      aria-expanded={sidebar.open}
      aria-controls={sidebar.id}
      onClick={sidebar.toggle}
    >
      {sidebar.open ? <Close /> : <Open />}
    </Button>
  );
}
