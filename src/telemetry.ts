// Opt-in telemetry (#761): the fact log hands every fact to `record`, which stores and queues the ones on the closed list while the answer is yes
// and nothing blocks it. The answer, the history and their deletion go through here, for the routes of server-telemetry.ts.
import { randomUUID } from 'node:crypto';
import type { FactRecord } from './facts.js';
import type { Logger } from './log.js';
import { optIn, optOut, readChoice, type TelemetryChoice, telemetryStatus, writeChoice } from './telemetry-consent.js';
import { type TelemetryContext, telemetryEvent } from './telemetry-events.js';
import { createTelemetryQueue, type TelemetryQueue } from './telemetry-queue.js';
import type { SendDeps } from './telemetry-send.js';
import { removeTelemetryStore, type TelemetryStore } from './telemetry-store.js';
import type { TelemetryBlock, TelemetryInfo, TelemetryPage, TelemetryStatus } from './types.js';

export const MAX_OPT_INS = 10;

/** A yes this daemon refuses: while something blocks telemetry, or after MAX_OPT_INS of them. */
export class TelemetryRefused extends Error {
  override readonly name = 'TelemetryRefused';
  constructor(readonly reason: TelemetryBlock | 'too_many') { super(reason); }
}

export interface TelemetryDeps {
  home: string;
  block: TelemetryBlock | undefined;
  store: TelemetryStore | undefined; // absent: no history to show (a blocked daemon), or a file that did not open, which block then says
  machine: Omit<TelemetryContext, 'installId' | 'salt' | 'session'>;
  send: Omit<SendDeps, 'appVersion'>;
  log: Pick<Logger, 'error' | 'warn' | 'debug'>;
}

export interface Telemetry {
  record(fact: FactRecord): void; // never throws: the fact log calls it on every fact, outside any guard
  info(): TelemetryInfo;
  page(before?: number): TelemetryPage;
  choose(isOn: boolean): TelemetryInfo; // throws TelemetryRefused, or the home's write error
  erase(): TelemetryInfo; // throws when the history or the answer could not go
  close(): void;
}

/** An embedded server's or a test's: no home to keep an answer in, so it reads as a build with no key. */
export const NO_TELEMETRY: Telemetry = {
  record: () => undefined, info: () => ({ status: { state: 'disabled', reason: 'no_key' }, stored: 0 }), page: () => ({ entries: [] }),
  choose: (isOn) => {
    if (isOn) throw new TelemetryRefused('no_key');
    return NO_TELEMETRY.info();
  },
  erase: () => NO_TELEMETRY.info(), close: () => undefined,
};

class HomeTelemetry implements Telemetry {
  readonly #deps: TelemetryDeps;
  #session = randomUUID(); // a new one with each id, so nothing sent ties the next id to a deleted one
  readonly #queue: TelemetryQueue | undefined;
  #choice: TelemetryChoice | undefined;
  #isBroken = false; // the store failed: with no record of what is sent, nothing is sent
  #isClosed = false;
  #optIns = 0;

  constructor(deps: TelemetryDeps) {
    this.#deps = deps;
    this.#choice = readChoice(deps.home, deps.log);
    const { store, send, machine, log } = deps;
    this.#queue = store && createTelemetryQueue({ store, send: { ...send, appVersion: machine.appVersion }, log, onError: (err) => this.#fail(err) });
    if (this.#isOn()) this.#guarded(() => this.#queue?.added()); // what the last daemon left
  }

  record(fact: FactRecord): void {
    this.#guarded(() => {
      const { installId, salt } = this.#choice ?? {};
      if (!this.#isOn() || installId === undefined || salt === undefined) return;
      const event = telemetryEvent(fact, { ...this.#deps.machine, installId, salt, session: this.#session });
      if (event === undefined) return;
      this.#deps.store?.add({ uuid: event.uuid, payload: JSON.stringify(event) });
      this.#queue?.added();
    });
  }

  info(): TelemetryInfo {
    const { installId } = this.#choice ?? {};
    return { status: this.#status(), ...(installId === undefined ? {} : { installId }), stored: this.#deps.store?.count() ?? 0 };
  }

  page(before?: number): TelemetryPage { return this.#deps.store?.page(before) ?? { entries: [] }; }

  choose(isOn: boolean): TelemetryInfo {
    if (isOn) this.#turnOn();
    else this.#turnOff(false);
    return this.info();
  }

  erase(): TelemetryInfo {
    this.#turnOff(true);
    return this.info();
  }

  // No flush: what is left goes on the next start, under the same uuid and timestamp
  close(): void {
    if (this.#isClosed) return;
    this.#isClosed = true;
    this.#queue?.stop();
    this.#deps.store?.close();
  }

  #status(): TelemetryStatus { return telemetryStatus(this.#deps.block ?? (this.#isBroken ? 'store_unavailable' : undefined), this.#choice); }
  #isOn(): boolean { return !this.#isClosed && this.#status().state === 'enabled'; }

  #turnOn(): void {
    const status = this.#status();
    if (status.state === 'enabled') return;
    if (status.state === 'disabled' && status.reason !== 'user_opt_out') throw new TelemetryRefused(status.reason);
    if (this.#optIns >= MAX_OPT_INS) throw new TelemetryRefused('too_many');
    this.#deps.store?.drop(); // an older list's yes may have left some: only what comes after this yes goes
    const choice = optIn(this.#choice, new Date().toISOString());
    writeChoice(this.#deps.home, choice); // saved before it counts: a yes that was not kept is not a yes
    this.#choice = choice;
    this.#optIns += 1;
  }

  // The reverse order of a yes: nothing goes from here on, whatever then fails, and the no is saved before the history is touched, so a history
  // that cannot be written never leaves a yes in the file for the next start
  #turnOff(isErase: boolean): void {
    this.#queue?.stop();
    const off = optOut(this.#choice, new Date().toISOString());
    this.#choice = off;
    try {
      writeChoice(this.#deps.home, off);
    } finally {
      if (isErase) this.#clear();
      else this.#deps.store?.drop();
    }
    if (!isErase) return;
    const erased = optOut(undefined, off.changedAt);
    writeChoice(this.#deps.home, erased);
    this.#choice = erased; // the id goes last: a deletion that failed still shows it
    this.#session = randomUUID();
  }

  #clear(): void {
    if (this.#deps.store) this.#deps.store.clear();
    else removeTelemetryStore(this.#deps.home); // a file that did not open holds a history all the same
  }

  #guarded(run: () => void): void {
    try {
      run();
    } catch (err) {
      this.#fail(err);
    }
  }

  #fail(err: unknown): void {
    if (this.#isClosed) return; // a request that ended after the stop
    this.#queue?.stop();
    if (!this.#isBroken) this.#deps.log.error(`telemetry: off until the next start, its history could not be written: ${err instanceof Error ? err.message : String(err)}`);
    this.#isBroken = true;
  }
}

export const createTelemetry = (deps: TelemetryDeps): Telemetry => new HomeTelemetry(deps);
