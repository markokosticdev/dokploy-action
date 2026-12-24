import * as core from "@actions/core";
import { redactText, stringifyRedacted } from "./client/redact.js";

export class Logger {
  constructor(private readonly secrets: string[]) {}

  info(message: string): void {
    core.info(redactText(message, this.secrets));
  }

  warning(message: string): void {
    core.warning(redactText(message, this.secrets));
  }

  debug(message: string): void {
    core.debug(redactText(message, this.secrets));
  }

  json(label: string, value: unknown): void {
    this.info(`${label}: ${stringifyRedacted(value, this.secrets)}`);
  }
}
