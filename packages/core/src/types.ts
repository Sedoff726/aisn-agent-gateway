import type {
  ReasonCode, RecordRef, SchemaRef, StartRecord, StartedBinding, TaskContract, WitnessEvent, WitnessOutcome,
} from "#aisn/ams";

export type Snapshot<T> = T extends object ? { readonly [K in keyof T]: Snapshot<T[K]> } : T;
export type ExecutionRoute = Pick<TaskContract["safety"]["operations"][number], "source_id" | "boundary_id" | "destination_id">;
export type FailureCode = ReasonCode | "APPROVAL_MISMATCH" | "UNSUPPORTED_MODULE" | "FIXTURE_MISMATCH" |
  "UNCORRELATED_OBSERVATION" | "ADAPTER_FAILURE" | "CAPTURE_INCOMPLETE";

export type AdapterFailure = {
  readonly status: "EXECUTION_ERROR" | "UNSUPPORTED";
  readonly code: FailureCode;
  readonly legacy?: { readonly code: string; readonly retryable: boolean };
};
export type AdapterResult = AdapterFailure | {
  readonly status: "RESULT";
  readonly value: unknown;
  readonly refs: readonly RecordRef[];
};

export type Candidate = { readonly authority: "UNVERIFIED"; readonly observations: readonly WitnessEvent[] } & (
  AdapterFailure |
  { readonly status: "INVALID"; readonly code: FailureCode } |
  { readonly status: "UNVERIFIED_RESULT"; readonly value: unknown; readonly schema: SchemaRef;
    readonly binding: StartedBinding; readonly refs: readonly RecordRef[] }
);

export interface ApprovedRun {
  readonly manifest: unknown;
  readonly contract: unknown;
  readonly start: unknown;
  readonly binding: unknown;
  readonly sourcePolicy: TaskContract["source_policy"];
  readonly now: () => number;
}

export interface FixtureAttempt {
  reserve(): WitnessEvent;
  dispatch(request: RecordRef, wireId?: number): WitnessEvent;
  respond(request: RecordRef, outcome: WitnessOutcome, wireId?: number): WitnessEvent;
}

// The T2 implementation is an in-memory capture of synthetic exchanges for one run.
export interface ExecutionObservations {
  retain(source: string, format: string, bytes: Uint8Array, binary?: boolean): Promise<RecordRef>;
  resolve(ref: RecordRef): Uint8Array | undefined;
  attempt(kind: string, route: ExecutionRoute, effectId?: string): FixtureAttempt;
  deny(kind: string, route: ExecutionRoute, reason: ReasonCode): Promise<void>;
}

export interface ExecutionContext {
  readonly binding: Snapshot<StartedBinding>;
  readonly contract: Snapshot<TaskContract>;
  readonly start: Readonly<StartRecord>;
  readonly now: () => number;
  readonly remainingMs: () => number;
  readonly observations: ExecutionObservations;
}

export interface ModuleAdapter {
  readonly manifest: unknown;
  execute(input: Snapshot<TaskContract["input"]["value"]>, context: ExecutionContext): Promise<AdapterResult>;
}
