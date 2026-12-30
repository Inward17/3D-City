/**
 * What is waiting, cheapest first.
 *
 * A binary heap. Finding a route settles every place in the city in order of
 * cost, and an imported district has the best part of a thousand of them.
 */
export class Heap<T> {
  private costs: number[] = [];
  private items: T[] = [];

  get size(): number {
    return this.items.length;
  }

  push(cost: number, item: T): void {
    let at = this.items.length;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (this.costs[parent] <= cost) break;
      this.costs[at] = this.costs[parent];
      this.items[at] = this.items[parent];
      at = parent;
    }
    this.costs[at] = cost;
    this.items[at] = item;
  }

  /** Only when `size` is not zero. */
  pop(): { cost: number; item: T } {
    const top = { cost: this.costs[0], item: this.items[0] };
    const cost = this.costs.pop()!;
    const item = this.items.pop()!;
    const count = this.items.length;
    if (count === 0) return top;
    let at = 0;
    for (let child = 1; child < count; child = at * 2 + 1) {
      if (child + 1 < count && this.costs[child + 1] < this.costs[child]) child++;
      if (this.costs[child] >= cost) break;
      this.costs[at] = this.costs[child];
      this.items[at] = this.items[child];
      at = child;
    }
    this.costs[at] = cost;
    this.items[at] = item;
    return top;
  }
}
