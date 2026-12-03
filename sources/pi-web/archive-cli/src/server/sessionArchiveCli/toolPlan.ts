import { patchOutputs, patchSections } from "./applyPatch.js";
import { textOf } from "./common.js";
import { textDetails, type TextDetails } from "./diffText.js";
import { fileDetails, patchDetails } from "./hunks.js";
import {
  getPath,
  isObject,
  MISSING,
  objectOf,
  putPath,
  sameJson,
  whole,
  type JsonPath,
} from "./json.js";
import { attachmentBlock, PiArguments, type AttachmentBlock } from "./toolArgs.js";
import {
  CALL_LINKS,
  Moved,
  RESULT_LINKS,
  storedPart,
  ToolCall,
  UNFINISHED_TOOL,
  type OpencodePart,
  type StoredPart,
  type ToolLink,
} from "./toolParts.js";

// The patches of an apply_patch on several files, one per file.
const FILES: JsonPath = ["state", "metadata", "files"];

interface PartRecord extends StoredPart {
  messageID: string;
  callID: string;
}

// Python takes an empty text for a missing one with "or".
function nonEmpty(text: string | undefined): string | undefined {
  return text === "" ? undefined : text;
}

function startsWith(path: JsonPath, head: JsonPath): boolean {
  return head.every((key, index) => path[index] === key);
}

function samePath(first: JsonPath, second: JsonPath): boolean {
  return first.length === second.length && startsWith(first, second);
}

// The pi tool calls of one opencode tool part: one call, or one per file of an
// apply_patch on several files, with the values of the part they hold unchanged.
export class ToolPlan {
  readonly part: OpencodePart;
  readonly moment: number;
  readonly calls: ToolCall[] = [];
  private readonly links: ToolLink[] = [];
  private readonly state: Readonly<Record<string, unknown>>;
  private readonly tool: string;
  // The tool result refers to the call by this id.
  private readonly callId: string;

  constructor(part: OpencodePart, version: string | undefined, finished: number) {
    this.part = part;
    this.state = objectOf(part.data["state"]);
    this.tool = textOf(part.data["tool"]) ?? "";
    this.callId = nonEmpty(textOf(part.data["callID"])) ?? part.partId;
    const times = objectOf(this.state["time"]);
    this.moment = whole(times["end"]) || whole(times["start"]) || finished;
    if (!this.patches()) this.single(version);
    for (const [index, call] of this.calls.entries()) this.linkValues(index, call);
  }

  private get completed(): boolean {
    return this.state["status"] === "completed";
  }

  // The files of a completed apply_patch, or none when one of them is not an object:
  // the sections go to the files by position.
  private patchFiles(): readonly Readonly<Record<string, unknown>>[] {
    if (this.tool !== "apply_patch" || !this.completed) return [];
    const files: unknown = objectOf(this.state["metadata"])["files"];
    if (!Array.isArray(files)) return [];
    const items: readonly unknown[] = files;
    return items.every(isObject) ? items : [];
  }

  // An apply_patch on several files becomes one call per file with its own result.
  private patches(): boolean {
    const files = this.patchFiles();
    const [first, ...others] = files;
    if (first !== undefined && others.length === 0) {
      this.onePatch(first);
      return true;
    }
    const patchText = textOf(objectOf(this.state["input"])["patchText"]) ?? "";
    const sections = files.length > 0 ? patchSections(patchText) : undefined;
    if (sections?.length !== files.length) return false;
    const output = textOf(this.state["output"]) ?? "";
    // An output that does not split goes whole to the first call.
    const unsplit = files.map((_, index) => (index === 0 ? output : ""));
    const outputs = patchOutputs(output, files) ?? unsplit;
    const extra = this.content().slice(1);
    for (const [index, change] of files.entries()) {
      const path = textOf(change["filePath"]) ?? "";
      const text = outputs[index] ?? "";
      this.calls.push(
        new ToolCall({
          callId: `${this.callId}-${String(index + 1)}`,
          name: "apply_patch",
          arguments: { path, patchText: sections[index] ?? "" },
          content: [{ type: "text", text }, ...(index === 0 ? extra : [])],
          isError: false,
          details: fileDetails(path, change),
        }),
      );
    }
    return true;
  }

  // An apply_patch on one file keeps its call: the path of the file, then the input.
  private onePatch(change: Readonly<Record<string, unknown>>): void {
    const path = textOf(change["filePath"]) ?? "";
    const values: Record<string, unknown> = { path };
    for (const [key, value] of Object.entries(objectOf(this.state["input"]))) {
      if (Object.hasOwn(values, key)) continue;
      putPath(values, [key], value);
      const source = ["state", "input", key];
      this.links.push({ source, call: 0, inResult: false, target: [key] });
    }
    this.calls.push(
      new ToolCall({
        callId: this.callId,
        name: "apply_patch",
        arguments: values,
        content: this.content(),
        isError: false,
        details: fileDetails(path, change),
      }),
    );
  }

  private single(version: string | undefined): void {
    const given = objectOf(this.state["input"]);
    const values = new PiArguments(this.tool, given, this.state["output"], version);
    this.calls.push(
      new ToolCall({
        callId: this.callId,
        name: values.name,
        arguments: values.values,
        content: this.content(),
        isError: !this.completed,
        details: this.details(values.values),
      }),
    );
    for (const [key, path] of values.kept) {
      const source = ["state", "input", key];
      this.links.push({ source, call: 0, inResult: false, target: path });
    }
  }

  private details(values: Readonly<Record<string, unknown>>): TextDetails | undefined {
    if (!this.completed) return undefined;
    const metadata = objectOf(this.state["metadata"]);
    const filediff = objectOf(metadata["filediff"]);
    const path = textOf(values["path"]) ?? "";
    if (this.tool === "edit") {
      const fromFile = fileDetails(path, filediff);
      if (fromFile !== undefined) return fromFile;
      const diff = nonEmpty(textOf(metadata["diff"]));
      return diff === undefined ? undefined : patchDetails(diff);
    }
    const before = textOf(filediff["before"]);
    const after = textOf(filediff["after"]);
    if (this.tool === "write" && before !== undefined && after !== undefined) {
      // pi writes no details for write: a convention of the script.
      return textDetails(path, before, after);
    }
    return undefined;
  }

  private content(): AttachmentBlock[] {
    const status = this.state["status"];
    if (status === "completed") {
      const output = this.state["output"];
      const text = typeof output === "string" ? output : "";
      const content: AttachmentBlock[] = [{ type: "text", text }];
      const attachments: unknown = this.state["attachments"];
      const items: readonly unknown[] = Array.isArray(attachments) ? attachments : [];
      for (const item of items) {
        if (isObject(item)) content.push(attachmentBlock(item));
      }
      return content;
    }
    if (status === "error") return [{ type: "text", text: this.errorText() }];
    return [{ type: "text", text: UNFINISHED_TOOL }];
  }

  // A call opencode stopped keeps what it printed so far, and pi writes an aborted bash
  // the same way: the output, an empty line and the error. The script writes only the
  // error (q2-interrupted, q7-interrupted-flag).
  private errorText(): string {
    const error = nonEmpty(textOf(this.state["error"])) ?? "error";
    const metadata = objectOf(this.state["metadata"]);
    const output = nonEmpty(textOf(metadata["output"]));
    if (metadata["interrupted"] !== true || output === undefined) return error;
    return `${output}\n\n${error}`;
  }

  private linkValues(index: number, call: ToolCall): void {
    const result = call.result(this.moment);
    for (const [source, target] of RESULT_LINKS) {
      // Each call of an apply_patch on several files holds the patch of its file.
      const several = this.calls.length > 1 && startsWith(source, FILES);
      const rest = source.slice(FILES.length + 1);
      const linked = several ? [...FILES, index, ...rest] : source;
      this.link(result, { source: linked, call: index, inResult: true, target });
    }
    for (const [source, target] of CALL_LINKS) {
      this.link(call.arguments, { source, call: index, inResult: false, target });
    }
  }

  private link(holder: unknown, link: ToolLink): void {
    const value = getPath(this.part.data, link.source);
    const held = getPath(holder, link.target);
    if (value === MISSING || held === MISSING || !sameJson(value, held)) return;
    if (this.links.every((item) => !samePath(item.source, link.source))) {
      this.links.push(link);
    }
  }

  // The custom entry of the part: without the values the call and its results hold,
  // and where they are.
  record(
    messageId: string,
    assistantId: string,
    resultIds: readonly string[],
  ): PartRecord {
    const moved = this.links.map((link) => this.moved(link, assistantId, resultIds));
    const stored = storedPart(this.part, moved);
    return { messageID: messageId, callID: this.callId, ...stored };
  }

  private moved(
    link: ToolLink,
    assistantId: string,
    resultIds: readonly string[],
  ): Moved {
    // Python fails on a missing id with IndexError; an undefined entry would lose the
    // value instead.
    if (link.inResult) {
      const entry = resultIds[link.call];
      if (entry === undefined) {
        throw new RangeError(`no result id for call ${String(link.call)}`);
      }
      return new Moved(link.source, entry, ["message", ...link.target]);
    }
    const call = this.calls[link.call];
    if (call === undefined) throw new RangeError(`no call ${String(link.call)}`);
    const target = ["message", "content", call.blockIndex, "arguments", ...link.target];
    return new Moved(link.source, assistantId, target);
  }
}
