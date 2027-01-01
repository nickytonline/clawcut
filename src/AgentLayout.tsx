import { Menu } from "@base-ui/react/menu";
import { Check, PanelRight, PanelLeft, PanelsTopLeft } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useSidebar } from "./components/ui/sidebar";

const layouts = [
  { value: "right", label: "Full height on right", Icon: PanelRight },
  { value: "left", label: "Full height on left", Icon: PanelLeft },
  { value: "above", label: "Above timeline", Icon: PanelsTopLeft },
] as const;
type Layout = (typeof layouts)[number]["value"];
const key = "clawcut.agentLayout";

function initialLayout(): Layout {
  try {
    const saved = localStorage.getItem(key);
    if (saved === "left" || saved === "above") {
      return saved;
    }
  } catch {
    // Layout preferences are optional.
  }
  return "right";
}

function subscribeWidth(update: () => void) {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
}

export function useAgentLayout(requestedLibraryWidth: number) {
  const [layout, setLayout] = useState(initialLayout);
  const sidebar = useSidebar(360);
  const width = useSyncExternalStore(subscribeWidth, () => window.innerWidth);
  const libraryMax = Math.min(720, Math.max(1000, width) - 350 - (sidebar.open ? 264 : 0));
  const libraryWidth = Math.min(requestedLibraryWidth, libraryMax);
  // Reserve room for transport controls, even when both sidebars are open.
  const max = Math.min(560, Math.max(1000, width) - libraryWidth - 350);
  const agent = { ...sidebar, width: Math.min(sidebar.width, max) };
  function change(value: Layout) {
    setLayout(value);
    try {
      localStorage.setItem(key, value);
    } catch {
      // Keep the choice for this window.
    }
  }
  return { layout, change, agent, max, libraryWidth, libraryMax };
}

export function AgentLayoutMenu({
  layout,
  change,
}: {
  layout: Layout;
  change: (value: Layout) => void;
}) {
  const Current = layouts.find((option) => option.value === layout)?.Icon ?? PanelRight;
  return (
    <Menu.Root>
      <Menu.Trigger className="btn" title="Agent panel layout" aria-label="Agent panel layout">
        <Current />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="z-30" sideOffset={6} collisionPadding={8}>
          <Menu.Popup className="media-menu" aria-label="Agent panel layout">
            <Menu.RadioGroup value={layout}>
              {layouts.map(({ value, label, Icon }) => (
                <Menu.RadioItem
                  key={value}
                  value={value}
                  closeOnClick
                  onClick={() => change(value)}
                >
                  <Icon /> {label}
                  <Menu.RadioItemIndicator className="ml-auto">
                    <Check />
                  </Menu.RadioItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
