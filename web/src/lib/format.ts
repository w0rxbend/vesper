const AVATAR_GRADIENTS = [
  "linear-gradient(135deg,#2dd4bf,#3b82f6)",
  "linear-gradient(135deg,#a78bfa,#ec4899)",
  "linear-gradient(135deg,#ffb04a,#ff5a7a)",
  "linear-gradient(135deg,#f59e0b,#ef4444)",
  "linear-gradient(135deg,#f472b6,#fb923c)",
  "linear-gradient(140deg,#4c1d95,#be185d)",
  "linear-gradient(140deg,#0f766e,#1d4ed8)",
  "linear-gradient(140deg,#7c2d12,#a21caf)",
] as const;

/** Picks a stable entry for an id, so the same person or room keeps the same colour everywhere. */
export function pickFor<T>(id: string, choices: readonly [T, ...T[]]): T {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) | 0;
  }
  return choices[Math.abs(hash) % choices.length] ?? choices[0];
}

export function gradientFor(id: string): string {
  return pickFor(id, AVATAR_GRADIENTS);
}

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return "?";
  if (words.length === 1) return Array.from(words[0] ?? "").slice(0, 2).join("").toUpperCase();
  const first = Array.from(words[0] ?? "")[0] ?? "";
  const last = Array.from(words[words.length - 1] ?? "")[0] ?? "";
  return (first + last).toUpperCase();
}

const KB = 1024;
const MB = KB * 1024;

export function formatBytes(bytes: number): string {
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  if (bytes >= KB) return `${Math.round(bytes / KB)} KB`;
  return `${bytes} B`;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

export function formatClock(epochMillis: number): string {
  return timeFormat.format(epochMillis);
}

/** Short relative label for lists: a clock time today, a weekday this week, a date otherwise. */
export function formatWhen(epochMillis: number, now: number = Date.now()): string {
  const age = now - epochMillis;
  const day = 24 * 60 * 60 * 1000;
  if (age < day && new Date(now).getDate() === new Date(epochMillis).getDate()) return formatClock(epochMillis);
  if (age < 2 * day) return "Yesterday";
  if (age < 7 * day) return dayFormat.format(epochMillis);
  return dateFormat.format(epochMillis);
}

export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const pad = (part: number) => part.toString().padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${pad(minutes)}:${pad(rest)}`;
}

export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}
