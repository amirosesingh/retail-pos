import { useRef, useState, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** A row or info button with a floating explanation. Touch has no hover. */
export function DetailTip({ children, label, detail, className }: {
  children: ReactNode;
  label?: string;
  detail: string;
  className: string;
}) {
  const [open, setOpen] = useState(false);
  const touch = useRef(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen} delayDuration={120}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-expanded={open}
          className={className}
          onPointerDown={event => {
            touch.current = event.pointerType !== "mouse";
            event.preventDefault();
          }}
          onClick={event => {
            // A mouse click after hover should keep the explanation visible.
            event.preventDefault();
            setOpen(current => touch.current || !event.detail ? !current : true);
          }}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={5}
        collisionPadding={12}
        className="z-[100] max-w-[min(17rem,calc(100vw-2rem))] whitespace-normal break-words rounded-lg px-3 py-2 text-xs leading-relaxed shadow-md"
      >
        {detail}
      </TooltipContent>
    </Tooltip>
  );
}
