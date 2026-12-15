/** Errors shared by the chain adapters. */

/** Data read from a chain did not pass the integrity checks (SR7, SR8). The API answers 502. */
export class IntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrityError";
  }
}

/** No witness node could confirm an answer of the main node (fail closed, SR7). The API answers 503. */
export class WitnessUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WitnessUnavailableError";
  }
}
