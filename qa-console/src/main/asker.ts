// A question the console puts to the user in the middle of a check or a fix,
// and the wait for its answer. Nothing that uses the Claude allowance or changes a file
// goes on while a question is open.
import type { AnswerRequest, Question, Result } from "../shared/ipc.ts";

/** Thrown through a check or a fix when the user stops it. */
export class Stopped extends Error {
  constructor(reason = "Stopped by you.") {
    super(reason);
  }
}

export class Asker {
  #waiting: { question: Question; resolve(answer: AnswerRequest): void; reject(error: Error): void } | null = null;

  get question(): Question | null {
    return this.#waiting?.question ?? null;
  }

  ask(question: Question): Promise<AnswerRequest> {
    this.#waiting?.reject(new Stopped("Another question took its place."));
    return new Promise((resolve, reject) => {
      this.#waiting = { question, resolve, reject };
    });
  }

  /** Takes the user's answer; it must name one of the options that were offered. */
  answer(answer: AnswerRequest): Result {
    const waiting = this.#waiting;
    if (!waiting) return { ok: false, message: "Nothing is being asked right now." };
    if (!waiting.question.options.some((option) => option.id === answer.option)) {
      return { ok: false, message: "That is not one of the choices." };
    }
    this.#waiting = null;
    waiting.resolve(answer);
    return { ok: true };
  }

  cancel(reason?: string): void {
    const waiting = this.#waiting;
    this.#waiting = null;
    waiting?.reject(new Stopped(reason));
  }
}
