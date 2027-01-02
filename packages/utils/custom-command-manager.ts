import { captureError } from "./error-capture.js";
import { pathToFileURL } from "node:url";

import { Result, TaggedError, type Result as ResultType } from "better-result";
import {
  buildCustomCommandTextName,
  decodeCustomCommandResult,
  discoverCustomCommands,
  type CustomCommandArgDef,
  type CustomCommandContext,
  type CustomCommandDiscoveryDependencies,
  type CustomCommandDiscoveryError,
  type CustomCommandResult,
  type DiscoveredCustomCommand,
} from "./custom-commands";
import { isPanic, isRecord, opaqueErrorCause, opaqueErrorMessage } from "./runtime-utils";

import {
  parseCustomCommandToken,
  type CustomCommandToken,
  type ParseCustomCommandTokenOpts,
} from "./custom-commands-menu";
import { assignMenuAliases, collapseWhitespace, type CustomCommandMenuEntry } from "./menu-aliases";

type CustomCommandModule = {
  readonly execute: (args: readonly unknown[], context: CustomCommandContext) => unknown;
};

export class CustomCommandExecutionFailed extends TaggedError("CustomCommandExecutionFailed")<{
  readonly cause?: unknown;
  readonly message: string;
}> {}

export class CustomCommandInvocationFailed extends TaggedError("CustomCommandInvocationFailed")<{
  readonly message: string;
}> {}

export type CustomCommandArgumentValue = string | number | boolean;
type ParsedCustomCommandArgument = CustomCommandArgumentValue | undefined;
function invocationFailed(message: string): ResultType<never, CustomCommandInvocationFailed> {
  return Result.err(new CustomCommandInvocationFailed({ message }));
}

function decodeCustomCommandModule(value: unknown): CustomCommandModule | null {
  if (!isRecord(value) || typeof value["execute"] !== "function") return null;
  const execute = value["execute"];
  return {
    execute: (args, context) => execute.call(value, args, context),
  };
}

async function importCustomCommandModule(params: {
  commandName: string;
  entrypointPath: string;
}): Promise<ResultType<CustomCommandModule, CustomCommandExecutionFailed>> {
  const captured = await Result.tryPromise({
    try: async () =>
      decodeCustomCommandModule(await import(pathToFileURL(params.entrypointPath).href)),
    catch: captureError,
  });
  if (captured.isErr()) {
    const caught = captured.error.cause;
    if (isPanic(caught)) throw caught;
    const cause = opaqueErrorCause(caught, "Opaque custom-command import failure");
    return Result.err(
      new CustomCommandExecutionFailed({
        ...params,
        cause,
        message: `Failed to import command '${params.commandName}': ${opaqueErrorMessage(cause, "Opaque custom-command import failure")}`,
      }),
    );
  }
  if (captured.value) return Result.ok(captured.value);
  return Result.err(
    new CustomCommandExecutionFailed({
      ...params,
      message: `Command '${params.commandName}' must export async execute(args, ctx).`,
    }),
  );
}

async function settleCustomCommand(params: {
  commandName: string;
  run: () => unknown;
}): Promise<ResultType<CustomCommandResult, CustomCommandExecutionFailed>> {
  const captured = await Result.tryPromise({
    try: async () => decodeCustomCommandResult(await params.run()),
    catch: captureError,
  });
  if (captured.isErr()) {
    const caught = captured.error.cause;
    if (isPanic(caught)) throw caught;
    const cause = opaqueErrorCause(caught, "Opaque custom-command rejection");
    return Result.err(
      new CustomCommandExecutionFailed({
        cause,
        message: `Command '${params.commandName}' rejected while executing: ${opaqueErrorMessage(cause, "Opaque custom-command rejection")}`,
      }),
    );
  }
  if (captured.value !== null) return Result.ok(captured.value);
  return Result.err(
    new CustomCommandExecutionFailed({
      message: `Command '${params.commandName}' returned an invalid tool result payload.`,
    }),
  );
}

function validateArgChoice(
  arg: CustomCommandArgDef,
  value: CustomCommandArgumentValue,
): ResultType<CustomCommandArgumentValue, CustomCommandInvocationFailed> {
  if (arg.type !== "string" || typeof value !== "string" || !arg.choices?.length) {
    return Result.ok(value);
  }
  if (arg.choices.includes(value)) return Result.ok(value);

  return invocationFailed(`Argument '${arg.key}' must be one of: ${arg.choices.join(", ")}.`);
}

function parseStringToken(token: string): string {
  if (token.length >= 2) {
    const first = token[0];
    const last = token[token.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return token.slice(1, -1);
    }
  }
  return token;
}

function parseNumberToken(token: string): ResultType<number, CustomCommandInvocationFailed> {
  const value = Number(token);
  if (!Number.isFinite(value)) {
    return invocationFailed(`Expected a number, got '${token}'.`);
  }
  return Result.ok(value);
}

function parseBooleanToken(token: string): ResultType<boolean, CustomCommandInvocationFailed> {
  const value = token.trim().toLowerCase();
  if (["true", "1", "yes", "y", "on"].includes(value)) return Result.ok(true);
  if (["false", "0", "no", "n", "off"].includes(value)) return Result.ok(false);
  return invocationFailed(`Expected a boolean, got '${token}'.`);
}

function parseArgValue(
  type: "string" | "number" | "boolean",
  raw: string,
): ResultType<CustomCommandArgumentValue, CustomCommandInvocationFailed> {
  if (type === "string") return Result.ok(parseStringToken(raw));
  if (type === "number") return parseNumberToken(raw);
  return parseBooleanToken(raw);
}

type CommandToken = {
  text: string;
  end: number;
  /** A quote that is never closed. The token then ends at the next space. */
  openQuote: "'" | '"' | null;
};

function readToken(text: string, from: number): CommandToken | null {
  const start = from + /^\s*/u.exec(text.slice(from))![0].length;
  if (start === text.length) return null;

  let quote: "'" | '"' | null = null;
  let end = start;
  for (; end < text.length; end += 1) {
    const ch = text[end]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/u.test(ch)) break;
  }
  if (!quote) return { text: text.slice(start, end), end, openQuote: null };
  const word = /^\S+/u.exec(text.slice(start))![0];
  return { text: word, end: start + word.length, openQuote: quote };
}

function unterminatedQuote(quote: "'" | '"'): ResultType<never, CustomCommandInvocationFailed> {
  return invocationFailed(`Unterminated ${quote} quote in command input.`);
}

/** Keeps the indentation of a prompt that starts on its own line. */
function cutPrompt(text: string, from: number): string {
  const rest = text.slice(from);
  const blankLines = /^(?:[^\S\n]*\n)+/u.exec(rest)?.[0];
  return blankLines === undefined ? rest.trimStart() : rest.slice(blankLines.length);
}

export type LoadedCustomCommand = DiscoveredCustomCommand & {
  textName: string;
  menuAlias: string | null;
};

export type ParsedCustomCommandInvocation = {
  command: LoadedCustomCommand;
  args: ParsedCustomCommandArgument[];
  prompt: string | null;
  text: string;
  source: "text" | "discord-slash";
};

type ParsedArgsAndPrompt = {
  args: ParsedCustomCommandArgument[];
  prompt: string | null;
};

export class CustomCommandManager {
  private readonly reserved = new Set(["lilac", "model", "divider"]);
  private readonly byMenuAlias = new Map<string, LoadedCustomCommand>();
  private readonly byName = new Map<string, LoadedCustomCommand>();
  private readonly warnings: string[] = [];

  constructor(
    private readonly dataDir: string,
    private readonly discoveryDependencies?: Partial<CustomCommandDiscoveryDependencies>,
  ) {}

  async init(): Promise<ResultType<void, CustomCommandDiscoveryError>> {
    this.byName.clear();
    this.byMenuAlias.clear();
    this.warnings.length = 0;

    const discovered = await discoverCustomCommands({
      dataDir: this.dataDir,
      dependencies: this.discoveryDependencies,
    });
    return discovered.map((entries) => {
      for (const entry of entries) {
        if (entry.type === "invalid") {
          this.warnings.push(`${entry.invalid.dir}: ${entry.invalid.reason}`);
          continue;
        }

        const cmd = entry.command;
        if (this.reserved.has(cmd.def.name)) {
          this.warnings.push(`${cmd.dir}: command name '${cmd.def.name}' is reserved`);
          continue;
        }
        if (this.byName.has(cmd.def.name)) {
          this.warnings.push(`${cmd.dir}: duplicate command name '${cmd.def.name}'`);
          continue;
        }

        this.byName.set(cmd.def.name, {
          ...cmd,
          textName: buildCustomCommandTextName(cmd.def.name),
          menuAlias: null,
        });
      }
      this.assignMenuAliases();
    });
  }

  list(): LoadedCustomCommand[] {
    return [...this.byName.values()].sort((a, b) => a.def.name.localeCompare(b.def.name));
  }

  listMenuEntries(): CustomCommandMenuEntry[] {
    return this.list().flatMap((cmd) =>
      cmd.menuAlias === null
        ? []
        : [
            {
              command: cmd.menuAlias,
              // Straight from the registry: a placeholder here would describe
              // the menu rather than the command it invokes.
              description: collapseWhitespace(cmd.def.description),
            },
          ],
    );
  }

  private assignMenuAliases(): void {
    const assignment = assignMenuAliases(
      this.list().map((cmd) => ({ name: cmd.def.name, dir: cmd.dir, textName: cmd.textName })),
    );
    this.warnings.push(...assignment.warnings);

    for (const [name, alias] of assignment.aliases) {
      const cmd = this.byName.get(name);
      if (!cmd) continue;
      const withAlias: LoadedCustomCommand = { ...cmd, menuAlias: alias };
      this.byName.set(name, withAlias);
      this.byMenuAlias.set(alias, withAlias);
    }
  }

  listWarnings(): string[] {
    return [...this.warnings];
  }

  get(name: string): LoadedCustomCommand | null {
    return this.byName.get(name) ?? null;
  }

  private resolveToken(token: CustomCommandToken): LoadedCustomCommand | null {
    if (token.form === "text") return this.get(token.name);
    return (token.alias === undefined ? null : this.byMenuAlias.get(token.alias)) ?? null;
  }

  /**
   * `opts.botUsername` is required for a command carrying an `@target` to be
   * recognized at all; without it such a command is treated as not ours.
   */
  peekTextName(text: string, opts: ParseCustomCommandTokenOpts = {}): string | null {
    const trimmed = text.trim();
    if (!trimmed.startsWith("/")) return null;
    const head = trimmed.slice(1).split(/\s/u, 1)[0];
    const token = head === undefined ? null : parseCustomCommandToken(head, opts);
    return token?.name ?? null;
  }

  parseText(
    text: string,
    opts: ParseCustomCommandTokenOpts = {},
  ): ResultType<ParsedCustomCommandInvocation | null, CustomCommandInvocationFailed> {
    const trimmed = text.trim();
    if (!trimmed.startsWith("/")) return Result.ok(null);
    const head = trimmed.split(/\s/u, 1)[0]!;
    const token = parseCustomCommandToken(head.slice(1), opts);
    if (!token) return Result.ok(null);
    const command = this.resolveToken(token);
    if (!command) return Result.ok(null);
    const parsed = this.parseArgsAndPrompt(command, trimmed.slice(head.length));
    if (parsed.isErr()) return Result.err(parsed.error);
    const value = parsed.value;
    return Result.ok({
      command,
      args: value.args,
      prompt: value.prompt,
      text: trimmed,
      source: "text",
    });
  }

  parseSlash(params: {
    name: string;
    rawArgs: Record<string, CustomCommandArgumentValue>;
    prompt?: string | null;
  }): ResultType<ParsedCustomCommandInvocation, CustomCommandInvocationFailed> {
    const { name, rawArgs } = params;
    const command = this.get(name);
    if (!command) {
      return invocationFailed(`Unknown custom command '${name}'.`);
    }

    const args: ParsedCustomCommandArgument[] = [];
    const parseAt = (index: number): ResultType<void, CustomCommandInvocationFailed> => {
      const arg = command.def.args[index];
      if (!arg) return Result.ok(undefined);
      const value = rawArgs[arg.key];
      if (value === undefined || value === null) {
        if (arg.required) {
          return invocationFailed(`Missing required argument '${arg.key}'.`);
        }
        args.push(undefined);
        return parseAt(index + 1);
      }
      const choice = validateArgChoice(arg, value);
      if (choice.isErr()) return Result.err(choice.error);
      const parsed = choice.value;
      args.push(parsed);
      return parseAt(index + 1);
    };
    const parsed = parseAt(0);
    if (parsed.isErr()) return Result.err(parsed.error);
    return Result.ok({
      command,
      args,
      prompt: params.prompt?.trim() ? params.prompt.trim() : null,
      text: this.formatText(
        command,
        command.def.args.flatMap((arg, index) => {
          const value = args[index];
          if (value === undefined) return [];
          return [`${arg.key}=${String(value)}`];
        }),
        params.prompt ?? null,
      ),
      source: "discord-slash",
    });
  }

  async execute(params: {
    command: LoadedCustomCommand;
    args: unknown[];
    context: CustomCommandContext;
    beforeExecute?: () => void;
  }): Promise<ResultType<CustomCommandResult, CustomCommandExecutionFailed>> {
    const commandName = params.command.def.name;
    const entrypointPath = params.command.entrypointPath;
    const imported = await importCustomCommandModule({ commandName, entrypointPath });
    if (imported.isErr()) return Result.err(imported.error);
    const commandModule = imported.value;
    params.beforeExecute?.();
    return await settleCustomCommand({
      commandName,
      run: () => commandModule.execute(params.args, params.context),
    });
  }

  formatPreview(invocation: ParsedCustomCommandInvocation): string {
    const baseText = this.formatText(
      invocation.command,
      invocation.command.def.args.flatMap((arg, index) => {
        const value = invocation.args[index];
        if (value === undefined) return [];
        return [`${arg.key}=${String(value)}`];
      }),
    );

    if (!invocation.prompt) return baseText;
    return `${baseText}\nPrompt: ${invocation.prompt}`;
  }

  private formatText(
    command: LoadedCustomCommand,
    parts: readonly string[],
    prompt?: string | null,
  ): string {
    const trimmedPrompt = prompt?.trim() ? prompt.trim() : null;
    if (parts.length === 0 && !trimmedPrompt) return `/${command.textName}`;
    if (parts.length === 0) return `/${command.textName} ${trimmedPrompt}`;
    if (!trimmedPrompt) return `/${command.textName} ${parts.join(" ")}`;
    return `/${command.textName} ${parts.join(" ")} ${trimmedPrompt}`;
  }

  private parseArgsAndPrompt(
    command: LoadedCustomCommand,
    text: string,
  ): ResultType<ParsedArgsAndPrompt, CustomCommandInvocationFailed> {
    const out: ParsedCustomCommandArgument[] = Array.from({
      length: command.def.args.length,
    });
    let pos = 0;
    let prompt: string | null = null;

    const parseAt = (from: number): ResultType<void, CustomCommandInvocationFailed> => {
      const token = readToken(text, from);
      if (!token) return Result.ok(undefined);
      const key = /^([^\s"'=]+)=/u.exec(token.text)?.[1];
      if (key !== undefined) {
        const raw = token.text.slice(key.length + 1);
        const index = command.def.args.findIndex((arg) => arg.key === key);
        if (index < 0) {
          return invocationFailed(`Unknown argument '${key}' for /${command.textName}.`);
        }
        if (token.openQuote) return unterminatedQuote(token.openQuote);
        const arg = command.def.args[index]!;
        const parsedValue = parseArgValue(arg.type, raw);
        if (parsedValue.isErr()) return Result.err(parsedValue.error);
        const value = parsedValue.value;
        const choice = validateArgChoice(arg, value);
        if (choice.isErr()) return Result.err(choice.error);
        const selected = choice.value;
        out[index] = selected;
        return parseAt(token.end);
      }

      while (pos < command.def.args.length && out[pos] !== undefined) {
        pos += 1;
      }
      const arg = command.def.args[pos];
      if (!arg) {
        prompt = cutPrompt(text, from);
        return Result.ok(undefined);
      }

      const parsedValue = parseArgValue(arg.type, token.text);
      if (parsedValue.isErr()) {
        if (arg.required) {
          return token.openQuote
            ? unterminatedQuote(token.openQuote)
            : Result.err(parsedValue.error);
        }
        prompt = cutPrompt(text, from);
        return Result.ok(undefined);
      }
      if (token.openQuote) return unterminatedQuote(token.openQuote);
      const choice = validateArgChoice(arg, parsedValue.value);
      if (choice.isErr()) return Result.err(choice.error);
      const selected = choice.value;
      out[pos] = selected;
      pos += 1;
      return parseAt(token.end);
    };

    const validateRequiredAt = (
      index: number,
    ): ResultType<ParsedArgsAndPrompt, CustomCommandInvocationFailed> => {
      const arg = command.def.args[index];
      if (!arg) {
        return Result.ok({ args: out, prompt });
      }
      if (arg.required && out[index] === undefined) {
        return invocationFailed(`Missing required argument '${arg.key}'.`);
      }
      return validateRequiredAt(index + 1);
    };
    const parsed = parseAt(0);
    if (parsed.isErr()) return Result.err(parsed.error);
    return validateRequiredAt(0);
  }
}
