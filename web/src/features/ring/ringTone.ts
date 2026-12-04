let context: AudioContext | null = null;

/**
 * A soft two-note chime for an incoming call. Browsers only allow sound after the page had a
 * click or key press; before that the context stays suspended and the ring is visual only.
 */
export function playRingTone(): void {
  if (typeof AudioContext === "undefined") return;
  context ??= new AudioContext();
  const audio = context;
  if (audio.state === "suspended") {
    void audio.resume().then(() => {
      if (audio.state === "running") chime(audio);
    }, ignoreBlockedAutoplay);
    return;
  }
  chime(audio);
}

function chime(audio: AudioContext): void {
  const start = audio.currentTime + 0.02;
  [659.25, 880].forEach((frequency, index) => {
    const at = start + index * 0.2;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.07, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.38);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(at);
    oscillator.stop(at + 0.4);
  });
}

/** A refused resume means autoplay is blocked; the visual ring still shows. */
function ignoreBlockedAutoplay(): void {}
