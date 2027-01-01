/**
 * Inputs in simulation ticks. The player's screen and the authority both
 * follow every input for exactly the same number of ticks, whatever the frame
 * rate and however uneven the connection is.
 *
 * `InputClock` runs in the browser and cuts time into ticks. `InputQueue` runs
 * at the authority and uses up one tick of input in each of its own. It says
 * how many ticks it has to spare, and the clock runs a few percent faster or
 * slower to keep that small.
 */
export const INPUT_TICK_S = 1 / 60;
/** What one input can cover. A longer gap means that the page stood still. */
export const MAX_INPUT_TICKS = 30;

/** Spare ticks at the worst moment. Fewer and an uneven connection runs dry, more and everything takes longer. */
const SPARE_MIN = 1;
const SPARE_MAX = 3;
const SPARE_GOAL = 2;
const MAX_RATE_CHANGE = 0.08;
/** How long the authority takes to notice a change, besides the delay of the connection. */
const SETTLE_S = 1;

export class InputClock {
  constructor() {
    this.reset();
  }

  reset() {
    this.leftS = 0;
    this.owedTicks = 0;
    this.waitS = 0;
  }

  /** Whole ticks since the last call. */
  advance(elapsedS) {
    const realS = Math.max(0, Math.min(Number(elapsedS) || 0, MAX_INPUT_TICKS * INPUT_TICK_S));
    this.waitS = Math.max(0, this.waitS - realS);
    const change = Math.max(-realS * MAX_RATE_CHANGE, Math.min(realS * MAX_RATE_CHANGE, this.owedTicks * INPUT_TICK_S));
    this.owedTicks -= change / INPUT_TICK_S;
    this.leftS += realS + change;
    const ticks = Math.min(MAX_INPUT_TICKS, Math.floor(this.leftS / INPUT_TICK_S + 1e-6));
    this.leftS = Math.max(0, this.leftS - ticks * INPUT_TICK_S);
    return ticks;
  }

  /** How far the picture is between the last two ticks, from 0 to 1. */
  get alpha() { return Math.min(1, this.leftS / INPUT_TICK_S); }

  /** What the authority had to spare lately. It answers late, so a change is given time to show. */
  observe(spareTicks, rttMs = 0) {
    if (!Number.isFinite(spareTicks) || this.waitS > 0 || Math.abs(this.owedTicks) > 0.5) return;
    if (spareTicks >= SPARE_MIN && spareTicks <= SPARE_MAX) return;
    this.owedTicks = SPARE_GOAL - spareTicks;
    const changeS = Math.abs(this.owedTicks) * INPUT_TICK_S / MAX_RATE_CHANGE;
    this.waitS = changeS + SETTLE_S + Math.max(0, rttMs) / 1000;
  }
}

/** More than this is not a late input but a player who was gone. */
const MAX_LATE_TICKS = 60;
const MAX_QUEUED_TICKS = 40;
/** The worst moment of the last half to whole second. */
const SPARE_WINDOW_TICKS = 30;

export class InputQueue {
  constructor() {
    this.clear();
  }

  clear() {
    this.waiting = [];
    this.waitingTicks = 0;
    this.current = null;
    this.usedTicks = 0;
    /** Ticks that ran without an input of their own. Those that come late for them are skipped. */
    this.lateTicks = 0;
    this.dryTicks = 0;
    this.spare = [Infinity, Infinity];
    this.windowTicks = 0;
  }

  push(input, onUse) {
    this.waiting.push(input);
    this.waitingTicks += input.ticks;
    while (this.waitingTicks > MAX_QUEUED_TICKS && this.waiting.length > 1) this.#use(onUse);
  }

  #use(onUse) {
    const input = this.waiting.shift();
    this.waitingTicks -= input.ticks;
    this.current = input;
    this.usedTicks = 0;
    onUse(input);
    return input;
  }

  /** Use one tick. `onUse` gets each input once, so that none of its clicks is lost. */
  take(onUse) {
    if (!this.current && !this.waiting.length) return;
    const spare = this.waitingTicks + (this.current ? this.current.ticks - this.usedTicks : 0) - this.lateTicks;
    this.spare[0] = Math.min(this.spare[0], spare - 1);
    if (++this.windowTicks >= SPARE_WINDOW_TICKS) {
      this.windowTicks = 0;
      this.spare = [Infinity, this.spare[0]];
    }
    this.lateTicks++;
    while (this.lateTicks > 0) {
      if (!this.current || this.usedTicks >= this.current.ticks) {
        if (!this.waiting.length) break;
        this.#use(onUse);
      }
      const ticks = Math.min(this.lateTicks, this.current.ticks - this.usedTicks);
      this.usedTicks += ticks;
      this.lateTicks -= ticks;
    }
    if (this.lateTicks > 0) this.dryTicks++;
    if (this.lateTicks > MAX_LATE_TICKS) this.lateTicks = 0;
  }

  /** The newest input in use, and for how many ticks the tank has followed it. */
  get ack() { return this.current ? { inputSeq: this.current.inputSeq, ticks: this.usedTicks + this.lateTicks } : null; }

  get spareTicks() {
    const spare = Math.min(...this.spare);
    return Number.isFinite(spare) ? spare : null;
  }
}
