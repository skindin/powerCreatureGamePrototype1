import type { BotControlApi } from "./BotControls.js";
import { sealBotObservation, type BotObservation } from "./BotObservation.js";
import type {
  BotScriptDescriptor,
  BotScriptExecutionResult,
  BotScriptMemory,
  BotScriptTickFn,
} from "./BotScriptTypes.js";

export interface BotSandboxOptions {
  /** Maximum loop guard checks allowed per tick (default 10,000). */
  maxLoopIterations?: number;
  /** Soft wall-clock execution budget per tick in ms (default 5 ms). */
  maxExecutionMs?: number;
  /** Consecutive tick errors before quarantining the script runner (default 5). */
  maxConsecutiveErrors?: number;
}

export type BotCompileResult =
  | {
      readonly ok: true;
      readonly fn: BotScriptTickFn;
      readonly instrumentedSource: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export type BotScriptValidationResult =
  | {
      readonly ok: true;
      readonly code: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

const DEFAULT_SANDBOX_OPTIONS: Required<BotSandboxOptions> = {
  maxLoopIterations: 10_000,
  maxExecutionMs: 5,
  maxConsecutiveErrors: 5,
};

const FORBIDDEN_ANYWHERE = new Set<string>([
  "constructor",
  "__proto__",
  "prototype",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

const FORBIDDEN_GLOBALS = new Set<string>([
  "window",
  "document",
  "globalThis",
  "self",
  "global",
  "process",
  "require",
  "module",
  "exports",
  "eval",
  "Function",
  "AsyncFunction",
  "GeneratorFunction",
  "Proxy",
  "Reflect",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "navigator",
  "location",
  "history",
  "importScripts",
  "postMessage",
  "Worker",
  "SharedArrayBuffer",
  "Atomics",
  "setTimeout",
  "setInterval",
  "requestAnimationFrame",
  "import",
]);

const SAFE_OBJECT = Object.freeze({
  keys: Object.keys,
  values: Object.values,
  entries: Object.entries,
  fromEntries: Object.fromEntries,
  assign: Object.assign,
  freeze: Object.freeze,
  isFrozen: Object.isFrozen,
  create: Object.create,
});

function createSandboxScope(): Record<PropertyKey, unknown> {
  const scope: Record<PropertyKey, unknown> = Object.create(null);
  scope.Math = Math;
  scope.Number = Number;
  scope.String = String;
  scope.Boolean = Boolean;
  scope.Array = Array;
  scope.JSON = JSON;
  scope.Map = Map;
  scope.Set = Set;
  scope.Object = SAFE_OBJECT;
  scope.isNaN = isNaN;
  scope.isFinite = isFinite;
  scope.parseInt = parseInt;
  scope.parseFloat = parseFloat;
  scope.Infinity = Infinity;
  scope.NaN = NaN;
  scope.undefined = undefined;

  return new Proxy(scope, {
    has(_target, prop): boolean {
      if (prop === Symbol.unscopables) {
        return false;
      }
      return true;
    },
    get(target, prop): unknown {
      if (prop === Symbol.unscopables) {
        return undefined;
      }
      return Object.prototype.hasOwnProperty.call(target, prop)
        ? target[prop]
        : undefined;
    },
    set(): boolean {
      return false;
    },
  });
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 36 // $
  );
}

function isIdentPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return isIdentStart(ch) || (code >= 48 && code <= 57);
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
}

function peekNextSignificantChar(source: string, start: number): string {
  const len = source.length;
  let i = start;
  while (i < len) {
    const ch = source[i];
    if (isWhitespace(ch)) {
      i++;
      continue;
    }
    if (ch === "/" && i + 1 < len) {
      if (source[i + 1] === "/") {
        i += 2;
        while (i < len && source[i] !== "\n") i++;
        continue;
      }
      if (source[i + 1] === "*") {
        i += 2;
        while (i + 1 < len && !(source[i] === "*" && source[i + 1] === "/")) i++;
        i += 2;
        continue;
      }
    }
    return ch;
  }
  return "";
}

type BraceKind = "block" | "do" | "template";
type ParenKind = "paren" | "loopHeader";

/**
 * Validates bot script source against forbidden identifiers/properties and injects
 * `__guard()` checks at the start of every loop body (`for`, `while`, `do...while`).
 */
export function validateAndInstrumentBotScript(source: string): BotScriptValidationResult {
  if (typeof source !== "string") {
    return { ok: false, error: "Bot script source must be a string." };
  }

  const len = source.length;
  let out = "";
  let i = 0;

  let prevSigChar = "";
  let prevPrevSigChar = "";

  const braceStack: BraceKind[] = [];
  const parenStack: ParenKind[] = [];

  let expectDoBodyBrace = false;
  let expectDoWhile = false;
  let expectLoopHeaderParen = false;
  let expectLoopBodyBrace = false;

  // When inside a template literal's text portion (not inside `${...}`).
  let inTemplateText = false;

  const setSigChar = (ch: string): void => {
    prevPrevSigChar = prevSigChar;
    prevSigChar = ch;
  };

  while (i < len) {
    if (inTemplateText) {
      const ch = source[i];
      if (ch === "\\" && i + 1 < len) {
        out += ch + source[i + 1];
        i += 2;
        continue;
      }
      if (ch === "`") {
        out += ch;
        i++;
        inTemplateText = false;
        setSigChar("`");
        continue;
      }
      if (ch === "$" && i + 1 < len && source[i + 1] === "{") {
        out += "${";
        i += 2;
        inTemplateText = false;
        braceStack.push("template");
        setSigChar("{");
        continue;
      }
      out += ch;
      i++;
      continue;
    }

    const ch = source[i];

    // Whitespace
    if (isWhitespace(ch)) {
      out += ch;
      i++;
      continue;
    }

    // Single-line comment
    if (ch === "/" && i + 1 < len && source[i + 1] === "/") {
      const start = i;
      i += 2;
      while (i < len && source[i] !== "\n") i++;
      out += source.slice(start, i);
      continue;
    }

    // Block comment
    if (ch === "/" && i + 1 < len && source[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i + 1 < len && !(source[i] === "*" && source[i + 1] === "/")) i++;
      if (i + 1 >= len) {
        return { ok: false, error: "Unterminated block comment." };
      }
      i += 2;
      out += source.slice(start, i);
      continue;
    }

    // String literals ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      if (expectDoBodyBrace || expectLoopBodyBrace) {
        return { ok: false, error: "Loops must use braces { ... }." };
      }
      expectDoWhile = false;
      expectLoopHeaderParen = false;
      const start = i;
      i++;
      while (i < len) {
        if (source[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out += source.slice(start, i);
      setSigChar(quote);
      continue;
    }

    // Template literal start
    if (ch === "`") {
      if (expectDoBodyBrace || expectLoopBodyBrace) {
        return { ok: false, error: "Loops must use braces { ... }." };
      }
      expectDoWhile = false;
      expectLoopHeaderParen = false;
      out += ch;
      i++;
      inTemplateText = true;
      continue;
    }

    // Identifiers & keywords
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < len && isIdentPart(source[i])) i++;
      const ident = source.slice(start, i);

      const isPropertyAccess = prevSigChar === "." && prevPrevSigChar !== ".";
      const nextSig = peekNextSignificantChar(source, i);
      const isObjectLiteralKey =
        !isPropertyAccess &&
        nextSig === ":" &&
        (prevSigChar === "{" || prevSigChar === ",");

      if (FORBIDDEN_ANYWHERE.has(ident)) {
        return { ok: false, error: `Forbidden identifier or property: "${ident}"` };
      }
      if (!isPropertyAccess && !isObjectLiteralKey && FORBIDDEN_GLOBALS.has(ident)) {
        return { ok: false, error: `Forbidden global access: "${ident}"` };
      }

      if (expectDoBodyBrace || expectLoopBodyBrace) {
        return { ok: false, error: "Loops must use braces { ... }." };
      }

      if (!isPropertyAccess && !isObjectLiteralKey) {
        if (ident === "do") {
          expectDoBodyBrace = true;
          expectDoWhile = false;
          expectLoopHeaderParen = false;
        } else if (ident === "for") {
          expectLoopHeaderParen = true;
          expectDoWhile = false;
        } else if (ident === "while") {
          if (expectDoWhile) {
            expectDoWhile = false;
            expectLoopHeaderParen = false;
          } else {
            expectLoopHeaderParen = true;
          }
        } else {
          expectDoWhile = false;
          expectLoopHeaderParen = false;
        }
      } else {
        expectDoWhile = false;
        expectLoopHeaderParen = false;
      }

      out += ident;
      // Record last character of identifier (distinct from punctuation like "." or ":")
      setSigChar("a");
      continue;
    }

    // Punctuation / operators
    if (ch === "{") {
      if (expectLoopBodyBrace) {
        out += "{ __guard(); ";
        braceStack.push("block");
        expectLoopBodyBrace = false;
      } else if (expectDoBodyBrace) {
        out += "{ __guard(); ";
        braceStack.push("do");
        expectDoBodyBrace = false;
      } else {
        out += "{";
        braceStack.push("block");
      }
      expectDoWhile = false;
      expectLoopHeaderParen = false;
      i++;
      setSigChar("{");
      continue;
    }

    if (expectDoBodyBrace || expectLoopBodyBrace) {
      return { ok: false, error: "Loops must use braces { ... }." };
    }

    if (ch === "}") {
      out += "}";
      i++;
      const popped = braceStack.pop();
      if (popped === "template") {
        inTemplateText = true;
        expectDoWhile = false;
        expectLoopHeaderParen = false;
      } else if (popped === "do") {
        expectDoWhile = true;
        expectLoopHeaderParen = false;
      } else {
        expectDoWhile = false;
        expectLoopHeaderParen = false;
      }
      setSigChar("}");
      continue;
    }

    if (ch === "(") {
      out += "(";
      i++;
      parenStack.push(expectLoopHeaderParen ? "loopHeader" : "paren");
      expectLoopHeaderParen = false;
      expectDoWhile = false;
      setSigChar("(");
      continue;
    }

    if (ch === ")") {
      out += ")";
      i++;
      const popped = parenStack.pop();
      if (popped === "loopHeader") {
        expectLoopBodyBrace = true;
      }
      expectLoopHeaderParen = false;
      expectDoWhile = false;
      setSigChar(")");
      continue;
    }

    expectDoWhile = false;
    expectLoopHeaderParen = false;
    out += ch;
    i++;
    setSigChar(ch);
  }

  if (expectDoBodyBrace || expectLoopBodyBrace) {
    return { ok: false, error: "Loops must use braces { ... }." };
  }

  return { ok: true, code: out };
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name;
  }
  return String(err);
}

/**
 * Validates, instruments, and compiles a bot script into a sandboxed synchronous tick function.
 * Supports both top-level statements and `function tick(obs, controls, memory) { ... }`.
 */
export function compileBotScript(
  source: string,
  options?: BotSandboxOptions
): BotCompileResult {
  const maxLoopIterations = Math.max(
    1,
    options?.maxLoopIterations ?? DEFAULT_SANDBOX_OPTIONS.maxLoopIterations
  );
  const maxExecutionMs = Math.max(
    0.1,
    options?.maxExecutionMs ?? DEFAULT_SANDBOX_OPTIONS.maxExecutionMs
  );

  const validation = validateAndInstrumentBotScript(source);
  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }

  const scope = createSandboxScope();
  const factorySource =
    "with (__scope) { return (function(obs, controls, memory, __guard) { \"use strict\";\n" +
    validation.code +
    "\nif (typeof tick === \"function\") { tick(obs, controls, memory); }\n}); }";

  let innerFn: (
    obs: Readonly<BotObservation>,
    controls: Readonly<BotControlApi>,
    memory: BotScriptMemory,
    guard: () => void
  ) => void;

  try {
    // eslint-disable-next-line no-new-func
    const factory = new Function("__scope", factorySource) as (
      scopeObj: Record<PropertyKey, unknown>
    ) => typeof innerFn;
    innerFn = factory(scope);
  } catch (err) {
    return { ok: false, error: `Compile error: ${formatError(err)}` };
  }

  const tickFn: BotScriptTickFn = (obs, controls, memory) => {
    let iterations = 0;
    const startTime = nowMs();

    const guard = (): void => {
      iterations++;
      if (iterations > maxLoopIterations) {
        throw new Error(`Loop iteration limit exceeded (${maxLoopIterations}).`);
      }
      if ((iterations & 127) === 0 && nowMs() - startTime > maxExecutionMs) {
        throw new Error(`Script execution time limit exceeded (${maxExecutionMs} ms).`);
      }
    };

    innerFn.call(undefined, obs, controls, memory, guard);
  };

  return {
    ok: true,
    fn: tickFn,
    instrumentedSource: validation.code,
  };
}

/**
 * Stateful execution wrapper around a single compiled bot script, owning its
 * isolated `memory` object, timing metrics, and repeated-error quarantine state.
 */
export class BotScriptRunner {
  private _script: BotScriptDescriptor;
  private compiledFn: BotScriptTickFn | null = null;
  private memory: BotScriptMemory = Object.create(null);
  private _compileError: string | null = null;
  private _lastError: string | null = null;
  private _consecutiveErrors = 0;
  private _quarantined = false;
  private _lastDurationMs = 0;
  private readonly options: Required<BotSandboxOptions>;

  constructor(script: BotScriptDescriptor, options?: BotSandboxOptions) {
    this.options = {
      maxLoopIterations: options?.maxLoopIterations ?? DEFAULT_SANDBOX_OPTIONS.maxLoopIterations,
      maxExecutionMs: options?.maxExecutionMs ?? DEFAULT_SANDBOX_OPTIONS.maxExecutionMs,
      maxConsecutiveErrors:
        options?.maxConsecutiveErrors ?? DEFAULT_SANDBOX_OPTIONS.maxConsecutiveErrors,
    };
    this._script = script;
    this.setScript(script);
  }

  public get script(): BotScriptDescriptor {
    return this._script;
  }

  public get scriptId(): string {
    return this._script.id;
  }

  public get scriptName(): string {
    return this._script.name;
  }

  public get isReady(): boolean {
    return this.compiledFn !== null && !this._quarantined;
  }

  public get isQuarantined(): boolean {
    return this._quarantined;
  }

  public get compileError(): string | null {
    return this._compileError;
  }

  public get lastError(): string | null {
    return this._lastError;
  }

  public get consecutiveErrors(): number {
    return this._consecutiveErrors;
  }

  public get lastDurationMs(): number {
    return this._lastDurationMs;
  }

  public getMemory(): Readonly<BotScriptMemory> {
    return this.memory;
  }

  public setScript(script: BotScriptDescriptor): BotCompileResult {
    this._script = script;
    this.memory = Object.create(null);
    this._lastError = null;
    this._consecutiveErrors = 0;
    this._quarantined = false;
    this._lastDurationMs = 0;

    const compiled = compileBotScript(script.source, this.options);
    if (!compiled.ok) {
      this.compiledFn = null;
      this._compileError = compiled.error;
      return compiled;
    }

    this.compiledFn = compiled.fn;
    this._compileError = null;
    return compiled;
  }

  public setCompiledScript(
    script: BotScriptDescriptor,
    compiledFn: BotScriptTickFn | null,
    compileError: string | null = null,
    preserveMemory = false
  ): void {
    this._script = script;
    this.compiledFn = compiledFn;
    this._compileError = compileError;
    if (!preserveMemory) {
      this.memory = Object.create(null);
    }
    this._lastError = null;
    this._consecutiveErrors = 0;
    this._quarantined = false;
    this._lastDurationMs = 0;
  }

  public resetMemory(): void {
    this.memory = Object.create(null);
    this._consecutiveErrors = 0;
    this._lastError = null;
    this._quarantined = false;
  }

  public runTick(
    obs: Readonly<BotObservation>,
    controls: Readonly<BotControlApi>
  ): BotScriptExecutionResult {
    if (!this.compiledFn) {
      return {
        ok: false,
        error: this._compileError ?? "No compiled bot script",
        durationMs: 0,
      };
    }

    if (this._quarantined) {
      return {
        ok: false,
        error: this._lastError ?? "Bot script quarantined after repeated errors",
        durationMs: 0,
      };
    }

    const safeObs = Object.isFrozen(obs) ? obs : sealBotObservation(obs);
    const start = nowMs();

    try {
      this.compiledFn(safeObs, controls, this.memory);
      const durationMs = Math.max(0, nowMs() - start);
      this._consecutiveErrors = 0;
      this._lastError = null;
      this._lastDurationMs = durationMs;
      return { ok: true, durationMs };
    } catch (err) {
      const durationMs = Math.max(0, nowMs() - start);
      const message = formatError(err);
      this._consecutiveErrors++;
      this._lastError = message;
      this._lastDurationMs = durationMs;
      if (this._consecutiveErrors >= this.options.maxConsecutiveErrors) {
        this._quarantined = true;
      }
      return { ok: false, error: message, durationMs };
    }
  }
}
