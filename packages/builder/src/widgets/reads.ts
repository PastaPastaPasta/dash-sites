/**
 * Which of a widget's reads may be drawn, and the newest block anything it drew was proved at. Only
 * the read begun last is drawn, and the block never goes down: what a widget has shown as hidden is
 * not shown again by an answer from before the hide, whichever of two reads comes back first.
 */
export class Reads {
  private begun = 0;
  private newest = 0;

  /** No read drawn from now on may be older than this block. */
  get floor(): number {
    return this.newest;
  }

  /** Begins a read. The answer says, when the read comes back, whether none was begun since. */
  begin(): () => boolean {
    const turn = ++this.begun;
    return () => turn === this.begun;
  }

  /** Takes note of blocks something was proved at, and gives the floor. */
  raise(...heights: number[]): number {
    this.newest = Math.max(this.newest, ...heights);
    return this.newest;
  }
}
