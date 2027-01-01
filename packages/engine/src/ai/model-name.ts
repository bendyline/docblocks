/**
 * A model's name as status lines and messages show it: the catalog label
 * without its trailing technical parenthetical, "Inkling 2 Mini" for
 * "Inkling 2 Mini (26B-A3B, NVFP4)". Only a parenthetical holding a digit
 * goes (sizes, quantizations, bit widths), so "Whisper base (English)" keeps
 * its words. Pickers keep the whole label: there the parenthetical is what
 * tells "Qwen 3.8 (27B, Q4)" from "Qwen 3.8 (27B, Q8)".
 */
export function modelShortName(label: string): string {
  const trimmed = label.trim();
  return trimmed.replace(/\s*\([^()]*\d[^()]*\)$/u, '') || trimmed;
}
