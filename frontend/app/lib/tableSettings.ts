export const tables = {
  walnut: { name: "Walnut", felt: "#f8e8c7", dark: "#8c3629", light: "#24584b", frame: "#633820" },
  coast: { name: "Coast", felt: "#e6f4ef", dark: "#274f75", light: "#bc7053", frame: "#254052" },
  grove: { name: "Grove", felt: "#c9dfc0", dark: "#244133", light: "#a3661d", frame: "#303526" },
};
export const pieces = {
  classic: { name: "Ivory & navy", WHITE: "#fff4d4", BLACK: "#102b4e" },
  ruby: { name: "Pearl & ruby", WHITE: "#fffdf7", BLACK: "#902338" },
  onyx: { name: "Honey & onyx", WHITE: "#ffc55c", BLACK: "#22242c" },
};
export type PieceStyle = keyof typeof pieces;
export type TableStyle = keyof typeof tables;
export type Preferences = { table: TableStyle; pieces: PieceStyle; sound: boolean; risk: boolean; pauseReview: boolean };
export const defaults: Preferences = { table: "walnut", pieces: "classic", sound: false, risk: true, pauseReview: true };

const key = "tolleh_table_v1";
export function loadPreferences(): Preferences {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "{}");
    return {
      table: Object.hasOwn(tables, v.table) ? v.table : defaults.table,
      pieces: Object.hasOwn(pieces, v.pieces) ? v.pieces : defaults.pieces,
      sound: v.sound === true,
      risk: v.risk !== false,
      pauseReview: v.pauseReview !== false,
    };
  } catch { return defaults; }
}
export function savePreferences(settings: Preferences) {
  try { localStorage.setItem(key, JSON.stringify(settings)); } catch { /* session only */ }
}

// Short, damped bursts of filtered noise model wood and dice impacts.
// Unlock from a user gesture only, with no external audio files or requests.
let context: AudioContext | undefined;
export function enableSounds() {
  try {
    context ??= new AudioContext();
    if (context.state === "suspended") void context.resume().catch(() => {});
  } catch { /* Browsers without Web Audio stay silent. */ }
}
export function tableSound(kind: "roll" | "hit" | "land") {
  const audio = context;
  if (!audio || audio.state !== "running" || document.hidden) return;
  const strike = (offset: number, pitch: number, volume: number) => {
    const start = audio.currentTime + offset;
    const noise = audio.createBuffer(1, Math.ceil(audio.sampleRate * 0.085), audio.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    const source = audio.createBufferSource();
    source.buffer = noise;
    const band = audio.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = pitch;
    band.Q.value = 2;
    const gain = audio.createGain();
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.08);
    source.connect(band).connect(gain).connect(audio.destination);
    source.start(start);
  };
  if (kind === "roll") {
    [0, 0.035, 0.095, 0.14, 0.19, 0.225, 0.25, 0.31].forEach((offset, i) =>
      strike(offset, 1800 + Math.random() * 1700, 0.3 - 0.02 * i));
  } else {
    strike(0, 670, 0.52);
    strike(0, 2200, 0.13);
    if (kind === "hit") strike(0.055, 1350, 0.48);
  }
}
