export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbClient {
  readonly kind: "sqlite" | "pg";
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export interface TxClient {
  readonly kind: "sqlite" | "pg";
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
}

export interface TransactionalDb extends DbClient {
  transaction<T>(fn: (tx: TxClient) => Promise<T>): Promise<T>;
}

export interface Migration {
  id: string;
  name: string;
  sql: string;
}

export interface MigrationRunnerResult {
  applied: string[];
  alreadyApplied: string[];
}
