// Nhận ra máy vừa thức sau khi sleep: đồng hồ hệ thống nhảy xa hơn hẳn nhịp của timer.
const TICK_MS = 15_000;
/** Trễ hơn chừng này mới coi là sleep, để một lượt nặng làm nghẽn event loop không bị nhầm. */
const SLEEP_GAP_MS = 60_000;

/** Số mili giây máy đã ngủ, hoặc undefined khi timer chỉ trễ bình thường. */
export function sleptFor(last: number, now: number, tickMs = TICK_MS, gapMs = SLEEP_GAP_MS): number | undefined {
  const late = now - last - tickMs;
  return late >= gapMs ? late : undefined;
}

export function watchWake(onWake: (sleptMs: number) => void, clock: () => number = Date.now): () => void {
  let last = clock();
  const timer = setInterval(() => {
    const now = clock();
    const slept = sleptFor(last, now);
    last = now;
    if (slept !== undefined) onWake(slept);
  }, TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
