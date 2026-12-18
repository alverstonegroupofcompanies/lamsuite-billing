import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// tailwind-merge must know the custom text sizes, or `text-display` would be
// treated as a colour and wrongly dropped next to `text-ink`.
const merge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: ["2xs", "display"] }],
    },
  },
});

/** Join class names; later Tailwind classes win over earlier ones. */
export function cx(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}
