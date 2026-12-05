import { useMediaQuery } from "../ui/useMediaQuery.ts";
import { useSettings } from "./settings.ts";

/**
 * Whether route changes may animate with the View Transitions API: the reduce-motion setting
 * "off" always allows it, "on" never does, and "system" follows the operating system. React
 * Router falls back to a plain navigation where the browser lacks document.startViewTransition.
 */
export function useViewTransition(): boolean {
  const setting = useSettings().appearance.reduceMotion;
  const osReduces = useMediaQuery("(prefers-reduced-motion: reduce)");
  return setting === "off" || (setting === "system" && !osReduces);
}
