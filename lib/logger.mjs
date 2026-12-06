// In-memory request log. Project #98.
export class RequestLog {
  constructor(limit = 50) {
    this.limit = limit;
    this.entries = [];
    this.nextId = 1;
  }

  add(entry) {
    const item = { id: this.nextId++, at: new Date().toISOString(), ...entry };
    this.entries.unshift(item);
    if (this.entries.length > this.limit) this.entries.length = this.limit;
    return item;
  }

  list() {
    return this.entries.slice();
  }
}