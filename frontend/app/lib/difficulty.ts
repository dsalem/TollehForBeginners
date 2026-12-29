const levels = ["BEGINNER", "INTERMEDIATE", "ADVANCED", "EXPERT"] as const;
export type ComputerDifficulty = (typeof levels)[number];
const key = "tolleh_difficulty_v1";

export function loadDifficulty(): ComputerDifficulty {
  try {
    const saved = window.localStorage.getItem(key);
    return levels.find((level) => level === saved) ?? "BEGINNER";
  } catch {
    return "BEGINNER";
  }
}

export function saveDifficulty(level: ComputerDifficulty) {
  try {
    window.localStorage.setItem(key, level);
  } catch {
    // The selection still applies to this tab.
  }
}
