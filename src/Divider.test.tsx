// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { Divider } from "./ui";

it.each(["pointercancel", "lostpointercapture", "pointerup"])(
  "only resizes for the captured pointer until %s",
  async (end) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const el = document.createElement("div");
    const root = createRoot(el);
    const change = vi.fn();
    try {
      await act(async () =>
        root.render(
          <Divider
            axis="bottom"
            label="Timeline"
            min={100}
            max={300}
            value={200}
            change={change}
          />,
        ),
      );
      const divider = el.querySelector<HTMLElement>('[role="separator"]')!;
      divider.setPointerCapture = vi.fn();
      const pointer = (type: string, clientY: number, pointerId = 1) =>
        act(async () => {
          divider.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId, clientY }));
        });
      await pointer("pointermove", 12);
      await pointer("pointerdown", 100);
      await pointer("pointerdown", 50, 2);
      await pointer("pointermove", 10, 2);
      await pointer(end, 0, 2);
      expect(divider.setPointerCapture).toHaveBeenCalledExactlyOnceWith(1);
      expect(change).not.toHaveBeenCalled();
      await pointer("pointermove", 80);
      expect(change).toHaveBeenCalledExactlyOnceWith(220);
      await pointer(end, 80);
      await pointer("pointermove", 90);
      expect(change).toHaveBeenCalledTimes(1);
      await pointer("pointerdown", 100);
      await pointer("pointermove", 300);
      expect(change).toHaveBeenLastCalledWith(100);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);
