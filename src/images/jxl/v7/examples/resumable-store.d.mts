import type {
  AdvanceOptions, Checkpoint, ResumableInput, ResumableOperation, ResumableStore, StartOptions,
} from 'rapier-jxl/resumable';

type Awaitable<T> = T | PromiseLike<T>;
export type StoreVersion = string | number;
export interface StoredJob<Input extends ResumableInput = ResumableInput> {
  readonly kind: 'resumable-job';
  readonly input: Input;
  readonly checkpoint: Checkpoint;
  readonly done: boolean;
  readonly canceled: boolean;
  readonly commit: string;
}
export interface Snapshot<Value> {
  readonly value: Value | null;
  readonly version: StoreVersion | null;
}
type PartStore<Store> = Store extends unknown ? Omit<Store, 'readSource'> : never;
export type DurableStore<Input extends ResumableInput = ResumableInput> = PartStore<ResumableStore> & {
  getVersioned(key: string): Awaitable<Snapshot<StoredJob<Input>>>;
  compareAndSet(key: string, expectedVersion: StoreVersion | null, value: StoredJob<Input>): Awaitable<
    {readonly ok: true; readonly version: StoreVersion} | {readonly ok: false}
  >;
};
type InputOf<Operation extends ResumableOperation> = StartOptions<Operation>['input'];
type JobOf<Operation extends ResumableOperation> = StoredJob<InputOf<Operation>>;
export interface DriverOptions<Operation extends ResumableOperation> {
  readonly operation: Operation;
  readonly store: DurableStore<InputOf<Operation>>;
  readonly readSource: (input: InputOf<Operation>, offset: number, length: number) => Awaitable<Uint8Array>;
}
export type StartCommand<Operation extends ResumableOperation> = Omit<StartOptions<Operation>, 'operation' | 'store'> & {
  readonly expectedVersion?: StoreVersion | null;
  readonly signal?: AbortSignal;
};
export interface FencedCommand {
  readonly generation: string;
  readonly expectedVersion: StoreVersion | null;
  readonly signal?: AbortSignal;
}
export interface AdvanceCommand extends FencedCommand, Pick<AdvanceOptions, 'budget'> {}
export type Stale<Value> = Snapshot<Value> & {readonly outcome: 'stale'};
export type TransitionOutcome<Value> = Stale<Value> | {
  readonly outcome: 'committed' | 'observed';
  readonly value: Value;
  readonly version: StoreVersion;
};
export type FinishOutcome<Operation extends ResumableOperation> = Stale<JobOf<Operation>> | {
  readonly outcome: 'finished';
  readonly value: JobOf<Operation>;
  readonly version: StoreVersion;
  readonly result: Awaited<ReturnType<Operation>>;
};
export interface DurableDriver<Operation extends ResumableOperation> {
  readonly inspect: (key: string) => Promise<Snapshot<JobOf<Operation>>>;
  readonly start: (key: string, command: StartCommand<Operation>) => Promise<TransitionOutcome<JobOf<Operation>>>;
  readonly advance: (key: string, command: AdvanceCommand) => Promise<TransitionOutcome<JobOf<Operation>>>;
  readonly finish: (key: string, command: FencedCommand) => Promise<FinishOutcome<Operation>>;
  readonly cancel: (key: string, command: FencedCommand) => Promise<TransitionOutcome<JobOf<Operation>>>;
}
export function createDurableDriver<Operation extends ResumableOperation>(
  options: DriverOptions<Operation>,
): DurableDriver<Operation>;
