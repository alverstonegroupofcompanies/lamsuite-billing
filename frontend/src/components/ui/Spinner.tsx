import React from "react";
import { Loader2 } from "lucide-react";
import { cx } from "./cx";

export const Spinner: React.FC<{ className?: string; label?: string }> = ({ className, label }) => (
  <Loader2
    role={label ? "img" : undefined}
    aria-label={label}
    aria-hidden={label ? undefined : true}
    className={cx("h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none", className)}
  />
);

export default Spinner;
