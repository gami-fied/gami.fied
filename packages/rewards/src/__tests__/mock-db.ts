import type { RewardTransaction } from '../award-xp.js';

export type DbOp = 'select' | 'insert' | 'update';

export interface RecordedDbCall {
  op: DbOp;
  table: unknown;
  values?: unknown;
  set?: unknown;
  limit?: number;
  forMode?: string;
  forOpts?: unknown;
  hasOnConflictDoNothing?: boolean;
  hasOnConflictDoUpdate?: boolean;
  onConflictTarget?: unknown;
  hasReturning?: boolean;
  joinedTables: unknown[];
}

type QueueItem = unknown | ((call: RecordedDbCall) => unknown | Promise<unknown>);

export class MockDb {
  public calls: RecordedDbCall[] = [];
  private queues = new Map<string, Map<unknown, QueueItem[]>>();
  public transactionCount = 0;

  private getTableQueue(op: DbOp, table: unknown): QueueItem[] {
    let byTable = this.queues.get(op);
    if (!byTable) {
      byTable = new Map();
      this.queues.set(op, byTable);
    }
    let list = byTable.get(table);
    if (!list) {
      list = [];
      byTable.set(table, list);
    }
    return list;
  }

  queue(op: DbOp, table: unknown, ...items: QueueItem[]): this {
    this.getTableQueue(op, table).push(...items);
    return this;
  }

  callsFor(op: DbOp, table?: unknown): RecordedDbCall[] {
    return this.calls.filter((c) => c.op === op && (table === undefined || c.table === table));
  }

  reset(): void {
    this.calls = [];
    this.queues.clear();
    this.transactionCount = 0;
  }

  private execute(call: RecordedDbCall): Promise<unknown> {
    this.calls.push(call);
    const list = this.getTableQueue(call.op, call.table);
    const next = list.shift();
    if (typeof next === 'function') {
      return Promise.resolve().then(() => (next as (c: RecordedDbCall) => unknown)(call));
    }
    return Promise.resolve(next ?? []);
  }

  private createBuilder(op: DbOp, table?: unknown) {
    const call: RecordedDbCall = {
      op,
      table,
      joinedTables: [],
    };
    const builder: Record<string, any> = {
      from: (t: unknown) => {
        call.table = t;
        return builder;
      },
      innerJoin: (t: unknown) => {
        call.joinedTables.push(t);
        return builder;
      },
      where: () => builder,
      orderBy: () => builder,
      groupBy: () => builder,
      limit: (n: number) => {
        call.limit = n;
        return builder;
      },
      for: (mode: string, opts?: unknown) => {
        call.forMode = mode;
        call.forOpts = opts;
        return builder;
      },
      values: (vals: unknown) => {
        call.values = vals;
        return builder;
      },
      set: (patch: unknown) => {
        call.set = patch;
        return builder;
      },
      onConflictDoNothing: (opts?: { target?: unknown }) => {
        call.hasOnConflictDoNothing = true;
        if (opts?.target) call.onConflictTarget = opts.target;
        return builder;
      },
      onConflictDoUpdate: (opts?: { target?: unknown }) => {
        call.hasOnConflictDoUpdate = true;
        if (opts?.target) call.onConflictTarget = opts.target;
        return builder;
      },
      returning: () => {
        call.hasReturning = true;
        return builder;
      },
      then: (onFulfilled?: (val: unknown) => unknown, onRejected?: (err: unknown) => unknown) =>
        this.execute(call).then(onFulfilled, onRejected),
      catch: (onRejected?: (err: unknown) => unknown) => this.execute(call).catch(onRejected),
    };
    return builder;
  }

  readonly tx = {
    select: () => this.createBuilder('select'),
    insert: (table: unknown) => this.createBuilder('insert', table),
    update: (table: unknown) => this.createBuilder('update', table),
  } as unknown as RewardTransaction;

  readonly db = {
    select: () => this.createBuilder('select'),
    insert: (table: unknown) => this.createBuilder('insert', table),
    update: (table: unknown) => this.createBuilder('update', table),
    transaction: async <T>(cb: (tx: RewardTransaction) => Promise<T>): Promise<T> => {
      this.transactionCount++;
      return cb(this.tx);
    },
  };
}
