import { useLayoutEffect, useRef, type ReactNode } from "react";
import { BASE, EASE, FAST, still } from "../motion";

/**
 * A card that rises over a dimmed page, or with ``drawer``, a panel that slides
 * over from the right and leaves the page readable beside it. Built on the
 * native <dialog> element, which handles Escape, keeps keyboard focus inside,
 * and makes the page behind it inert. On phones both dock to the bottom.
 */
export function Sheet({ title, onClose, children, drawer = false, action }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  drawer?: boolean;
  action?: ReactNode; // at the right of the title
}) {
  const ref = useRef<HTMLDialogElement>(null);

  // A layout effect, so its cleanup runs while the sheet is still on the page to be copied.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      const leave = pictureOf(dialog, drawer);
      dialog.close();
      // Only once it's really gone (in development, React also runs this right after opening).
      queueMicrotask(() => !dialog.isConnected && leave?.());
    };
  }, [drawer]);

  return (
    <dialog
      ref={ref}
      className={`sheet ${drawer ? "drawer" : ""}`}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault(); // Escape: let React decide, so state stays in sync
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose(); // click on the dimmed backdrop
      }}
    >
      <div className="sheet-body">
        <div className="sheet-head">
          <button type="button" className="btn-link" onClick={onClose}>{drawer ? "Close" : "Cancel"}</button>
          <h2>{title}</h2>
          {action ?? <span />}
        </div>
        {children}
      </div>
    </dialog>
  );
}

/**
 * React takes a closed sheet off the page at once, whether you cancelled or
 * saved. So a still copy of it is what fades or slides away, and nothing has to
 * wait for it: the page is already usable. Returns how to show that copy.
 */
function pictureOf(dialog: HTMLDialogElement, drawer: boolean): (() => void) | null {
  if (still() || !dialog.open) return null;
  const at = dialog.getBoundingClientRect();
  const ghost = document.createElement("div");
  ghost.className = `${dialog.className} sheet-ghost`;
  ghost.inert = true;
  ghost.append(...dialog.cloneNode(true).childNodes);
  Object.assign(ghost.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` });
  // A copy starts scrolled to the top; put each part back where it was.
  const copies = ghost.querySelectorAll("*");
  const scrolled: [Element, number][] = [[ghost, dialog.scrollTop]];
  dialog.querySelectorAll("*").forEach((el, i) => el.scrollTop && scrolled.push([copies[i], el.scrollTop]));
  const dim = document.createElement("div");
  dim.className = `sheet-dim ${drawer ? "light" : ""}`;

  return () => {
    document.body.append(dim, ghost);
    for (const [el, top] of scrolled) el.scrollTop = top;
    const docked = window.matchMedia("(max-width: 560px)").matches;
    const slides = docked || drawer;
    const to = docked ? "translateY(100%)" : drawer ? "translateX(100%)" : "translateY(6px) scale(0.985)";
    const timing: KeyframeAnimationOptions = { duration: slides ? BASE : FAST, easing: EASE, fill: "forwards" };
    dim.animate([{ opacity: 1 }, { opacity: 0 }], timing);
    ghost.animate([{ opacity: 1, transform: "none" }, { opacity: slides ? 1 : 0, transform: to }], timing).onfinish = () => {
      dim.remove();
      ghost.remove();
    };
  };
}
