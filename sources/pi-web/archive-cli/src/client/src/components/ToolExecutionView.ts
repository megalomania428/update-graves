import { LitElement, css, html } from "lit";
import { editInputLineClass, liveEditInputDiff } from "../editInputDiff";
import { customElement, property, state } from "lit/decorators.js";
import { writeClipboardText } from "../clipboard";
import { toolArgsCardVisible, toolContentCardVisible } from "../chatDisclosureModes";
import { findWrapAnchor, measureAnchorTop, type WrapAnchor } from "../formatting/wrapAnchor";
import type { CodeHighlightLine } from "../codeHighlight";
import { languageForPath } from "../codeLanguage";
import type { CodeLanguage } from "../codeLanguage";
import { chatSpanSegments, chatTokenSegment, type ChatSpanTitles } from "../chatMeta";
import { renderMetaSegments, type ToolExecutionPart } from "./shared";

const TOOL_TIME_TITLES: ChatSpanTitles = { duration: "Run time", start: "Started at", end: "Finished at" };
const MAX_COLLAPSED_DIFF_LINES = 180;
let codeHighlightModulePromise: Promise<typeof import("../codeHighlight")> | undefined;

interface ToolTarget {
  label: "Command" | "File" | "Input";
  text: string;
}

type ToolScroller = "details" | "args" | "content" | "diff" | "result";

interface ToolScrollerState {
  pinned: boolean;
  initialized: boolean;
}

interface InputCardOptions {
  scroller: "args" | "content";
  label: string;
  text: string;
  copyText: string;
  language: CodeLanguage | undefined;
  numbered: boolean;
  open: boolean;
  showFull: boolean;
  copied: boolean;
  live: boolean;
  fullLabel: string;
  copyLabel: string;
  onToggle: (event: Event) => void;
  onCopy: (value: string) => Promise<void>;
  onShowAll: () => void;
}

const TOOL_SCROLLERS: ToolScroller[] = ["details", "args", "content", "diff", "result"];
const TOOL_SCROLLER_SELECTORS: Record<ToolScroller, string> = {
  details: ".text-body .detail-target-value",
  args: '[data-scroller="args"]',
  content: '[data-scroller="content"]',
  diff: ".diff-details .diff",
  result: ".result-body .detail-result pre",
};
const WRAP_LABELS: Record<ToolScroller, string> = {
  details: "Details",
  args: "Arguments",
  content: "Written content",
  diff: "Diff",
  result: "Result",
};
const NO_WRAP: Record<ToolScroller, boolean> = {
  details: false,
  args: false,
  content: false,
  diff: false,
  result: false,
};
const MAX_LIVE_HIGHLIGHT_TEXT_LENGTH = 65_536;

@customElement("tool-execution-view")
export class ToolExecutionView extends LitElement {
  @property({ attribute: false }) execution: ToolExecutionPart | undefined;
  @property({ attribute: false }) diffOpen = true;
  @property({ attribute: false }) detailsOpen = false;
  @property({ attribute: false }) resultOpen = false;
  @property({ attribute: false }) argsOpen = false;
  @property({ attribute: false }) contentOpen = true;
  @state() private showFullDiff = false;
  @state() private showFullArgs = false;
  @state() private showFullContent = false;
  @state() private copied = false;
  @state() private copiedArgs = false;
  @state() private copiedContent = false;
  @state() private copiedDetails = false;
  @state() private copiedResult = false;
  @state() private wrapped: Record<ToolScroller, boolean> = { ...NO_WRAP };
  private sectionCopyGeneration = 0;
  private readonly sectionCopyTimers: Record<"details" | "result", number | undefined> = { details: undefined, result: undefined };
  private codeHighlightModule: typeof import("../codeHighlight") | undefined;
  private codeHighlightLoadStarted = false;
  private scrollerListenersAttached = false;
  private callIdentityToolCallId: string | undefined;
  private callIdentityToolName: string | undefined;
  private callIdentityStatus: ToolExecutionPart["status"] | undefined;
  private pendingInputScrollRestore: { scroller: "args" | "content"; scrollTop: number } | undefined;
  private sawLiveExecution = false;
  private pendingWrapScroll: { scroller: ToolScroller; pinned: boolean; ratio: number; anchor: WrapAnchor | undefined } | undefined;
  private readonly scrollerStates: Record<ToolScroller, ToolScrollerState> = {
    details: { pinned: true, initialized: false },
    args: { pinned: true, initialized: false },
    content: { pinned: true, initialized: false },
    diff: { pinned: true, initialized: false },
    result: { pinned: true, initialized: false },
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.attachScrollerListeners();
  }

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("execution")) this.syncCallIdentity(this.execution);
  }

  override updated(): void {
    this.attachScrollerListeners();
    const execution = this.execution;
    if (execution === undefined) return;
    const live = isLiveExecution(execution);
    const wasLive = this.sawLiveExecution;
    if (live) this.sawLiveExecution = true;
    for (const scroller of TOOL_SCROLLERS) {
      const element = this.findScroller(scroller);
      if (element === undefined || !this.isScrollerOpen(element)) continue;
      const state = this.scrollerStates[scroller];
      if (!state.initialized) {
        this.scrollScrollerToBottom(scroller, element);
        continue;
      }
      if (state.pinned && (live || wasLive)) this.scrollScrollerToBottom(scroller, element);
    }
    this.restoreWrapScroll();
    this.restorePendingInputScroll();
    if (!live && wasLive) this.sawLiveExecution = false;
  }

  override disconnectedCallback(): void {
    this.detachScrollerListeners();
    super.disconnectedCallback();
  }

  private attachScrollerListeners(): void {
    if (this.scrollerListenersAttached) return;
    this.renderRoot.addEventListener("scroll", this.onScrollerScroll, true);
    this.renderRoot.addEventListener("toggle", this.onScrollerToggle, true);
    this.scrollerListenersAttached = true;
  }

  private detachScrollerListeners(): void {
    if (!this.scrollerListenersAttached) return;
    this.renderRoot.removeEventListener("scroll", this.onScrollerScroll, true);
    this.renderRoot.removeEventListener("toggle", this.onScrollerToggle, true);
    this.scrollerListenersAttached = false;
  }

  private syncCallIdentity(execution: ToolExecutionPart | undefined): void {
    if (execution === undefined) {
      if (this.callIdentityStatus !== undefined) this.resetPerCallState();
      this.callIdentityToolCallId = undefined;
      this.callIdentityToolName = undefined;
      this.callIdentityStatus = undefined;
      return;
    }
    const toolCallId = execution.toolCallId === "" ? undefined : execution.toolCallId;
    const previousStatus = this.callIdentityStatus;
    const returnedToLive = (previousStatus === "success" || previousStatus === "error")
      && isLiveExecution(execution);
    const identityChanged = previousStatus === undefined
      || this.callIdentityToolCallId !== toolCallId
      || (toolCallId === undefined
        && (this.callIdentityToolName !== execution.toolName || returnedToLive));
    if (identityChanged) this.resetPerCallState();
    this.callIdentityToolCallId = toolCallId;
    this.callIdentityToolName = execution.toolName;
    this.callIdentityStatus = execution.status;
  }

  private resetPerCallState(): void {
    for (const scroller of TOOL_SCROLLERS) {
      this.scrollerStates[scroller].pinned = true;
      this.scrollerStates[scroller].initialized = false;
    }
    this.sawLiveExecution = false;
    this.showFullArgs = false;
    this.showFullContent = false;
    this.pendingInputScrollRestore = undefined;
    this.copiedArgs = false;
    this.copiedContent = false;
    this.copiedDetails = false;
    this.copiedResult = false;
    this.sectionCopyGeneration += 1;
    window.clearTimeout(this.sectionCopyTimers.details);
    window.clearTimeout(this.sectionCopyTimers.result);
    this.sectionCopyTimers.details = undefined;
    this.sectionCopyTimers.result = undefined;
    this.wrapped = { ...NO_WRAP };
    this.pendingWrapScroll = undefined;
  }

  private readonly onScrollerScroll = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    for (const scroller of TOOL_SCROLLERS) {
      if (!target.matches(TOOL_SCROLLER_SELECTORS[scroller])) continue;
      const distanceFromBottom = target.scrollHeight - target.clientHeight - target.scrollTop;
      this.scrollerStates[scroller].pinned = distanceFromBottom <= 4;
      return;
    }
  };

  private readonly onScrollerToggle = (event: Event): void => {
    const details = event.target;
    if (!(details instanceof HTMLDetailsElement)) return;
    let scroller: ToolScroller | undefined;
    if (details.matches(".text-body")) scroller = "details";
    else if (details.matches(".input-card") && details.querySelector('[data-scroller="args"]') !== null) scroller = "args";
    else if (details.matches(".input-card") && details.querySelector('[data-scroller="content"]') !== null) scroller = "content";
    else if (details.matches(".diff-details")) scroller = "diff";
    else if (details.matches(".result-body")) {
      scroller = "result";
      this.resultOpen = details.open;
    }
    if (scroller === undefined || !details.open) return;
    const element = this.findScroller(scroller);
    if (element === undefined) return;
    this.scrollerStates[scroller].pinned = true;
    if (!this.scrollScrollerToBottom(scroller, element)) this.requestUpdate();
  };

  private findScroller(scroller: ToolScroller): HTMLElement | undefined {
    return this.renderRoot.querySelector<HTMLElement>(TOOL_SCROLLER_SELECTORS[scroller]) ?? undefined;
  }

  private isScrollerOpen(element: HTMLElement): boolean {
    return element.closest("details")?.open === true;
  }

  private scrollScrollerToBottom(scroller: ToolScroller, element: HTMLElement): boolean {
    if (element.clientHeight <= 0) return false;
    element.scrollTop = element.scrollHeight;
    this.scrollerStates[scroller].initialized = true;
    return true;
  }

  private showAllInput(scroller: "args" | "content"): void {
    const element = this.findScroller(scroller);
    if (element !== undefined) {
      this.pendingInputScrollRestore = { scroller, scrollTop: element.scrollTop };
    }
    if (scroller === "args") this.showFullArgs = true;
    else this.showFullContent = true;
  }

  private restorePendingInputScroll(): void {
    const pending = this.pendingInputScrollRestore;
    if (pending === undefined) return;
    const element = this.findScroller(pending.scroller);
    if (element === undefined || element.clientHeight <= 0) return;
    element.scrollTop = pending.scrollTop;
    this.pendingInputScrollRestore = undefined;
  }

  private toggleWrap(scroller: ToolScroller, event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    const element = this.findScroller(scroller);
    const range = element === undefined ? 0 : element.scrollHeight - element.clientHeight;
    this.pendingWrapScroll = {
      scroller,
      pinned: this.scrollerStates[scroller].pinned
        && (range > 0 || (this.execution !== undefined && isLiveExecution(this.execution))),
      ratio: element === undefined || range <= 0 ? 0 : element.scrollTop / range,
      anchor: element === undefined || range <= 0 ? undefined : findWrapAnchor(element),
    };
    this.wrapped = { ...this.wrapped, [scroller]: !this.wrapped[scroller] };
  }

  private restoreWrapScroll(): void {
    const pending = this.pendingWrapScroll;
    if (pending === undefined) return;
    this.pendingWrapScroll = undefined;
    const element = this.findScroller(pending.scroller);
    if (element === undefined || !this.isScrollerOpen(element)) return;
    if (pending.pinned) {
      this.scrollScrollerToBottom(pending.scroller, element);
      return;
    }
    const anchor = pending.anchor;
    const anchorTop = anchor === undefined ? undefined : measureAnchorTop(element, anchor);
    if (anchor !== undefined && anchorTop !== undefined) {
      element.scrollTop += anchorTop - element.getBoundingClientRect().top - anchor.distance;
      return;
    }
    element.scrollTop = pending.ratio * Math.max(0, element.scrollHeight - element.clientHeight);
  }

  private renderWrapToggle(scroller: ToolScroller) {
    const wrapped = this.wrapped[scroller];
    const label = `Wrap long lines in ${WRAP_LABELS[scroller]}`;
    const className = scroller === "details" || scroller === "result" ? "wrap-toggle" : "toolbar-wrap";
    return html`<button class=${className} type="button" title=${label} aria-label=${label} aria-pressed=${String(wrapped)} @click=${(event: Event) => { this.toggleWrap(scroller, event); }}>wrap</button>`;
  }

  private renderSectionCopy(section: "details" | "result", text: string) {
    const copied = section === "details" ? this.copiedDetails : this.copiedResult;
    const label = `${copied ? "Copied" : "Copy"} ${WRAP_LABELS[section]}`;
    return html`<button class="section-copy" type="button" title=${label} aria-label=${label} @click=${(event: Event) => { void this.copySection(section, text, event); }}>${copied ? "copied" : "copy"}</button>`;
  }

  private async copySection(section: "details" | "result", text: string, event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    const generation = this.sectionCopyGeneration;
    const copied = await writeClipboardText(text);
    if (!copied || generation !== this.sectionCopyGeneration) return;
    if (section === "details") this.copiedDetails = true;
    else this.copiedResult = true;
    window.clearTimeout(this.sectionCopyTimers[section]);
    this.sectionCopyTimers[section] = window.setTimeout(() => {
      this.sectionCopyTimers[section] = undefined;
      if (section === "details") this.copiedDetails = false;
      else this.copiedResult = false;
    }, 1200);
  }

  override render() {
    const execution = this.execution;
    if (execution === undefined) return null;

    const path = pathFromArgs(execution.args);
    const actualDiff = diffFromDetails(execution.details);
    const preview = execution.preview;
    const visibleDiff = actualDiff ?? preview?.diff;
    const diffStats = visibleDiff === undefined ? undefined : countDiffLines(visibleDiff);
    const previewMismatch = actualDiff !== undefined && preview?.diff !== undefined && actualDiff !== preview.diff;
    const isLive = execution.status === "pending" || execution.status === "running";
    const previewError = isLive && preview?.error !== undefined && preview.error !== "" ? preview.error : undefined;
    const target = toolTarget(execution, path);
    const meta = [
      ...(execution.usage === undefined ? [] : [chatTokenSegment(execution.usage, " (reported by the tool)")]),
      ...chatSpanSegments(execution.startedAt, isLive ? undefined : execution.endedAt, TOOL_TIME_TITLES),
    ];

    return html`
      <section class=${`tool-card ${execution.status}`}>
        <div class="tool-header">
          <div class="tool-title">
            <span class="status-icon" aria-hidden="true">${statusIcon(execution.status)}</span>
            <strong>${execution.toolName}</strong>
            ${this.renderHeaderTarget(target)}
          </div>
          <div class="tool-meta">
            ${editCountLabel(execution) === undefined ? null : html`<span>${editCountLabel(execution)}</span>`}
            ${diffStats === undefined ? null : html`<span class="diff-stats"><b class="added">+${diffStats.added}</b><span>/</span><b class="removed">-${diffStats.removed}</b></span>`}
            <span class="status-label">${statusLabel(execution.status)}</span>
            ${meta.length === 0 ? null : html`<span class="tool-time">${renderMetaSegments(meta)}</span>`}
          </div>
        </div>

        ${previewMismatch ? html`<p class="notice">Applied diff differs from the preview.</p>` : null}
        ${this.renderTargetBody(target)}
        ${this.renderArgsBody(execution)}
        ${this.renderContentBody(execution)}
        ${visibleDiff === undefined ? this.renderEditInputBody(execution) : this.renderDiffBody(visibleDiff, actualDiff === undefined ? "Preview diff" : "Applied diff", false)}
        ${this.renderResultBody(previewError ?? execution.resultText, execution.status === "error" || previewError !== undefined)}
      </section>
    `;
  }

  private renderHeaderTarget(target: ToolTarget | undefined) {
    if (target === undefined) return null;
    const className = target.label === "File" ? "path" : "summary";
    return html`<span class=${className} title=${target.text} aria-label=${`${target.label}: ${target.text}`}>${target.text}</span>`;
  }

  private renderExpandedTarget(target: ToolTarget | undefined) {
    if (target === undefined) return null;
    return html`
      <div class="detail-target">
        <span class="detail-label">${target.label}</span>
        <pre class=${this.wrapped.details ? "detail-target-value wrap" : "detail-target-value"}>${target.text}</pre>
      </div>
    `;
  }

  private renderTargetBody(target: ToolTarget | undefined) {
    if (target === undefined) return null;
    return html`
      <details class="text-body" ?open=${this.detailsOpen}>
        <summary>Details <span class="summary-actions">${this.renderWrapToggle("details")}${this.renderSectionCopy("details", target.text)}</span></summary>
        ${this.renderExpandedTarget(target)}
      </details>
    `;
  }

  private renderArgsBody(execution: ToolExecutionPart) {
    if (!toolArgsCardVisible(execution)) return null;
    let serialized: unknown;
    try {
      serialized = JSON.stringify(execution.args, null, 2);
    } catch {
      return null;
    }
    if (typeof serialized !== "string") return null;
    const text = serialized;
    return this.renderInputCard({
      scroller: "args",
      label: "Arguments",
      text,
      copyText: text,
      language: "json",
      numbered: false,
      open: this.argsOpen,
      showFull: isLiveExecution(execution) || this.showFullArgs,
      copied: this.copiedArgs,
      live: isLiveExecution(execution),
      fullLabel: "Full JSON",
      copyLabel: "Copy JSON",
      onToggle: (event) => { this.onInputToggle("args", event); },
      onCopy: (value) => this.copyInput("args", value),
      onShowAll: () => { this.showAllInput("args"); },
    });
  }

  private renderContentBody(execution: ToolExecutionPart) {
    if (!toolContentCardVisible(execution)) return null;
    const text = getString(execution.args, "content");
    if (text === undefined) return null;
    const displayText = text.endsWith("\n") ? text.slice(0, -1) : text;
    const language = languageForPath(pathFromArgs(execution.args));
    return this.renderInputCard({
      scroller: "content",
      label: "Written content",
      text: displayText,
      copyText: text,
      language,
      numbered: true,
      open: this.contentOpen,
      showFull: isLiveExecution(execution) || this.showFullContent,
      copied: this.copiedContent,
      live: isLiveExecution(execution),
      fullLabel: "Full content",
      copyLabel: "Copy content",
      onToggle: (event) => { this.onInputToggle("content", event); },
      onCopy: (value) => this.copyInput("content", value),
      onShowAll: () => { this.showAllInput("content"); },
    });
  }

  private renderInputCard(options: InputCardOptions) {
    const {
      scroller,
      label,
      text,
      copyText,
      language,
      numbered,
      open,
      showFull,
      copied,
      live,
      fullLabel,
      copyLabel,
      onToggle,
      onCopy,
      onShowAll,
    } = options;
    const lines = text.split("\n");
    const truncated = !showFull && lines.length > MAX_COLLAPSED_DIFF_LINES;
    const visibleLines = truncated ? lines.slice(0, MAX_COLLAPSED_DIFF_LINES) : lines;
    return html`
      <details class="input-card" ?open=${open} @toggle=${onToggle}>
        <summary>
          <span>${label}</span>
          <small>${String(lines.length)} ${lines.length === 1 ? "line" : "lines"}</small>
        </summary>
        <div class="diff-toolbar">
          <span>${truncated ? `Showing ${String(visibleLines.length)} of ${String(lines.length)} lines` : fullLabel}</span>
          ${this.renderWrapToggle(scroller)}
          <button type="button" @click=${() => { void onCopy(copyText); }}>${copied ? "Copied" : copyLabel}</button>
        </div>
        <pre class=${this.wrapped[scroller] ? "input-card-pre wrap" : "input-card-pre"} data-scroller=${scroller} aria-label=${label}>${this.renderCodeLines(visibleLines, language, numbered, live, text.length)}</pre>
        ${truncated ? html`
          <button class="show-more" type="button" @click=${onShowAll}>
            Show all ${String(lines.length)} lines
          </button>
        ` : null}
      </details>
    `;
  }

  private renderCodeLines(
    lines: string[],
    language: CodeLanguage | undefined,
    numbered: boolean,
    live: boolean,
    textLength: number,
  ) {
    const shouldHighlight = language !== undefined
      && (!live || textLength <= MAX_LIVE_HIGHLIGHT_TEXT_LENGTH);
    if (shouldHighlight && this.codeHighlightModule === undefined) this.loadCodeHighlightModule();
    const highlightedLines: CodeHighlightLine[] = !shouldHighlight || this.codeHighlightModule === undefined
      ? lines.map((text) => text === "" ? [] : [{ text }])
      : this.codeHighlightModule.highlightCode(lines.join("\n"), language, { cache: !live });
    if (shouldHighlight && this.codeHighlightModule !== undefined) {
      const root = this.renderRoot;
      if (root instanceof ShadowRoot) this.codeHighlightModule.installCodeHighlightStyles(root);
    }
    const lineCount = highlightedLines.length;
    const lineNumberDigits = String(lineCount).length;
    const lineNumberStyle = numbered ? `--line-number-width: ${String(lineNumberDigits)}ch` : "";
    return html`<code class=${numbered ? "input-code numbered" : "input-code"} style=${lineNumberStyle}>${highlightedLines.map((line, index) => html`<span class="code-line">${numbered ? html`<span class="line-number" aria-hidden="true">${String(index + 1)}</span>` : null}<span class="line-content">${line.map((segment) => segment.className === undefined ? segment.text : html`<span class=${segment.className}>${segment.text}</span>`)}</span></span>`)}</code>`;
  }

  private loadCodeHighlightModule(): void {
    if (this.codeHighlightLoadStarted) return;
    this.codeHighlightLoadStarted = true;
    codeHighlightModulePromise ??= import("../codeHighlight");
    void codeHighlightModulePromise.then((module) => {
      this.codeHighlightModule = module;
      if (this.isConnected) this.requestUpdate();
    }).catch(() => { return; });
  }

  private onInputToggle(kind: "args" | "content", event: Event): void {
    const details = event.currentTarget;
    if (!(details instanceof HTMLDetailsElement)) return;
    if (kind === "args") this.argsOpen = details.open;
    else this.contentOpen = details.open;
  }

  private async copyInput(kind: "args" | "content", text: string): Promise<void> {
    const copied = await writeClipboardText(text);
    if (kind === "args") this.copiedArgs = copied;
    else this.copiedContent = copied;
    if (!copied) return;
    window.setTimeout(() => {
      if (kind === "args") this.copiedArgs = false;
      else this.copiedContent = false;
    }, 1200);
  }

  private renderResultBody(text: string | undefined, isError: boolean) {
    if (text === undefined || text === "") return null;
    return html`
      <details class="result-body" ?open=${this.resultOpen || isError}>
        <summary>Result <span class="summary-actions">${this.renderWrapToggle("result")}${this.renderSectionCopy("result", text)}</span></summary>
        <div class="detail-result"><pre class=${this.wrapped.result ? "wrap" : ""}>${text}</pre></div>
      </details>
    `;
  }

  private renderDiffBody(diff: string, label: string, editInput: boolean) {
    const lines = diff.split("\n");
    const truncated = !editInput && !this.showFullDiff && lines.length > MAX_COLLAPSED_DIFF_LINES;
    const visibleLines = truncated ? lines.slice(0, MAX_COLLAPSED_DIFF_LINES) : lines;
    const diffLineClass = editInput ? editInputLineClass : unifiedDiffLineClass;
    return html`
      <details class="diff-details" ?open=${this.diffOpen} @toggle=${(event: Event) => { this.onDiffToggle(event); }}>
        <summary>
          <span>${label}</span>
          <small>${String(lines.length)} ${lines.length === 1 ? "line" : "lines"}</small>
        </summary>
        <div class="diff-toolbar">
          <span>${truncated ? `Showing ${String(visibleLines.length)} of ${String(lines.length)} lines` : "Full diff"}</span>
          ${this.renderWrapToggle("diff")}
          <button type="button" @click=${() => { void this.copyDiff(diff); }}>${this.copied ? "Copied" : "Copy diff"}</button>
        </div>
        <pre class=${this.wrapped.diff ? "diff wrap" : "diff"} aria-label=${label}><code class="diff-content">${visibleLines.map((line) => html`<span class=${diffLineClass(line)}>${line}</span>`)}</code></pre>
        ${truncated ? html`
          <button class="show-more" type="button" @click=${() => { this.showFullDiff = true; }}>
            Show all ${String(lines.length)} diff lines
          </button>
        ` : null}
      </details>
    `;
  }

  private renderEditInputBody(execution: ToolExecutionPart) {
    const text = liveEditInputDiff(execution);
    return text === undefined ? null : this.renderDiffBody(text, "Edit input", true);
  }

  private onDiffToggle(event: Event): void {
    const details = event.currentTarget;
    if (details instanceof HTMLDetailsElement) this.diffOpen = details.open;
  }

  private async copyDiff(diff: string): Promise<void> {
    const copied = await writeClipboardText(diff);
    if (!copied) {
      this.copied = false;
      return;
    }
    this.copied = true;
    window.setTimeout(() => { this.copied = false; }, 1200);
  }

  static override styles = css`
    :host { display: block; width: 100%; max-width: 100%; min-width: 0; color: var(--pi-text); }
    .tool-card { display: grid; gap: 8px; width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box; overflow: hidden; border: 1px solid var(--pi-border); border-radius: 8px; background: var(--pi-bg); padding: 9px; color: var(--pi-text); }
    .tool-card.running, .tool-card.pending { border-color: var(--pi-warning-border); background: var(--pi-warning-surface); }
    .tool-card.success { border-color: var(--pi-success-border); background: var(--pi-success-bg); }
    .tool-card.error { border-color: var(--pi-danger); background: color-mix(in srgb, var(--pi-danger) 10%, var(--pi-bg)); }
    .tool-header { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; min-width: 0; }
    .tool-title { flex: 1 1 auto; display: inline-flex; align-items: baseline; gap: 7px; min-width: 0; }
    .status-icon { flex: 0 0 auto; color: var(--pi-muted); }
    strong { flex: 0 0 auto; color: var(--pi-text); }
    .path, .summary { display: block; flex: 1 1 auto; min-width: 0; max-width: 100%; overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain; scrollbar-width: thin; white-space: pre; color: var(--pi-accent); font: 13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; direction: ltr; text-align: left; unicode-bidi: isolate; }
    .summary { color: var(--pi-muted); font-family: inherit; }
    .tool-meta { flex: 0 0 auto; display: inline-flex; align-items: baseline; gap: 8px; color: var(--pi-muted); font-size: 12px; }
    .diff-stats { display: inline-flex; gap: 3px; }
    .added, .diff .added { color: var(--pi-success); }
    .removed, .diff .removed { color: var(--pi-danger); }
    .status-label { text-transform: uppercase; letter-spacing: .04em; color: var(--pi-muted); }
    .tool-time { color: var(--pi-dim); font-size: 11px; white-space: nowrap; }
    .notice { margin: 0; color: var(--pi-warning); }
    .muted { margin: 0; color: var(--pi-muted); }
    .text-body, .result-body { border-top: 1px solid var(--pi-border-muted); padding-top: 6px; }
    .detail-target, .detail-result { display: grid; gap: 4px; margin-top: 8px; min-width: 0; }
    .detail-label { color: var(--pi-muted); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
    .text-body pre, .result-body pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--pi-text); }
    .detail-result pre { box-sizing: border-box; max-width: 100%; overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain; scrollbar-width: thin; border: 1px solid var(--pi-border-muted); border-radius: 7px; background: var(--pi-bg); padding: 8px; white-space: pre; overflow-wrap: normal; direction: ltr; text-align: left; unicode-bidi: isolate; }
    .detail-target-value { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--pi-accent); font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; direction: ltr; text-align: left; unicode-bidi: isolate; }
    .diff-details { min-width: 0; max-width: 100%; border-top: 1px solid var(--pi-border-muted); padding-top: 6px; }
    .diff-details > summary { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; min-width: 0; color: var(--pi-muted); cursor: pointer; }
    .diff-details > summary span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .diff-details > summary small { flex: 0 0 auto; color: var(--pi-dim); }
    .diff-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; margin-top: 8px; color: var(--pi-muted); font-size: 12px; }
    .diff-toolbar span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    button { border: 1px solid var(--pi-border); border-radius: 6px; background: var(--pi-surface); color: var(--pi-text); padding: 3px 7px; font: 12px system-ui, sans-serif; cursor: pointer; }
    button:hover, button:focus { border-color: var(--pi-accent); }
    .diff { box-sizing: border-box; width: 100%; max-width: 100%; min-width: 0; margin: 0; overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain; border: 1px solid var(--pi-border-muted); border-radius: 7px; background: var(--pi-bg); padding: 8px 0; color: var(--pi-muted); font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; line-height: 1.45; }
    .diff-content { display: block; width: max-content; min-width: 100%; }
    .diff span { display: block; min-height: 1.45em; padding: 0 8px; white-space: pre; }
    .diff .context { color: var(--pi-muted); }
    .diff .hunk { color: var(--pi-accent); }
    .diff .file { color: var(--pi-dim); }
    .diff .meta { color: var(--pi-dim); }
    .diff .added { background: color-mix(in srgb, var(--pi-success) 12%, transparent); }
    .diff .removed { background: color-mix(in srgb, var(--pi-danger) 12%, transparent); }
    .show-more { justify-self: start; }
    .input-card { min-width: 0; max-width: 100%; border-top: 1px solid var(--pi-border-muted); padding-top: 6px; }
    .input-card > summary { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; min-width: 0; color: var(--pi-muted); cursor: pointer; }
    .input-card > summary span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .input-card > summary small { flex: 0 0 auto; color: var(--pi-dim); }
    .input-card-pre { box-sizing: border-box; width: 100%; max-width: 100%; min-width: 0; max-height: 50vh; max-height: 50dvh; margin: 6px 0 0; overflow-x: auto; overflow-y: auto; border: 1px solid var(--pi-border-muted); border-radius: 7px; background: var(--pi-bg); padding: 8px; color: var(--pi-text); font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre; }
    .input-code { display: block; width: max-content; min-width: 100%; font: inherit; }
    .code-line { display: flex; min-height: 1.45em; white-space: pre; }
    .line-content { flex: 0 0 auto; white-space: pre; }
    .line-number { box-sizing: border-box; flex: 0 0 var(--line-number-width); width: var(--line-number-width); margin-right: 1em; color: var(--pi-dim); text-align: right; user-select: none; -webkit-user-select: none; }
    .tool-card .text-body .detail-target-value { max-height: 50vh; max-height: 50dvh; overflow-y: auto; }
    .tool-card .result-body .detail-result pre { max-height: 50vh; max-height: 50dvh; overflow-y: auto; }
    .tool-card .diff { max-height: 50vh; max-height: 50dvh; overflow-y: auto; }
    .text-body .detail-target-value { box-sizing: border-box; max-width: 100%; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: thin; white-space: pre; overflow-wrap: normal; }
    .text-body .detail-target-value.wrap, .result-body .detail-result pre.wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
    .input-card-pre.wrap .input-code, .diff.wrap .diff-content { width: auto; }
    .input-card-pre.wrap .line-content { flex: 1 1 auto; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
    .diff.wrap span { white-space: pre-wrap; overflow-wrap: anywhere; }
    .diff-toolbar .toolbar-wrap { margin-left: auto; }
    .summary-actions { float: right; display: inline-flex; align-items: center; gap: 4px; margin-left: 8px; }
    .wrap-toggle, .section-copy { box-sizing: border-box; height: 14px; padding: 0 6px; color: var(--pi-muted); font: 11px/12px system-ui, sans-serif; }
    .wrap-toggle[aria-pressed="true"], .toolbar-wrap[aria-pressed="true"] { border-color: var(--pi-accent); background: color-mix(in srgb, var(--pi-accent) 15%, var(--pi-surface)); color: var(--pi-accent); }
    details:not([open]) > summary > .summary-actions { display: none; }
  `;
}

function isLiveExecution(execution: ToolExecutionPart): boolean {
  return execution.status === "pending" || execution.status === "running";
}

function toolTarget(execution: ToolExecutionPart, path: string | undefined): ToolTarget | undefined {
  if (path !== undefined && path !== "") return { label: "File", text: path };
  const command = getString(execution.args, "command");
  if (command !== undefined && command !== "") return { label: "Command", text: command };
  if (execution.summary !== "") return { label: "Input", text: execution.summary };
  return undefined;
}

function pathFromArgs(args: unknown): string | undefined {
  return getString(args, "path") ?? getString(args, "file_path");
}

function editCountLabel(execution: ToolExecutionPart): string | undefined {
  if (execution.toolName !== "edit") return undefined;
  const edits = getProperty(execution.args, "edits");
  if (Array.isArray(edits)) return `${String(edits.length)} edit${edits.length === 1 ? "" : "s"}`;
  if (typeof getProperty(execution.args, "oldText") === "string" && typeof getProperty(execution.args, "newText") === "string") return "1 edit";
  return undefined;
}

function diffFromDetails(details: unknown): string | undefined {
  return getString(details, "diff");
}

function countDiffLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (isAddedDiffLine(line)) added++;
    else if (isRemovedDiffLine(line)) removed++;
  }
  return { added, removed };
}

function unifiedDiffLineClass(line: string): string {
  if (isAddedDiffLine(line)) return "added";
  if (isRemovedDiffLine(line)) return "removed";
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+++") || line.startsWith("---")) return "file";
  if (line.startsWith("diff ") || line.startsWith("index ")) return "meta";
  return "context";
}

function isAddedDiffLine(line: string): boolean {
  return line.startsWith("+") && !line.startsWith("+++");
}

function isRemovedDiffLine(line: string): boolean {
  return line.startsWith("-") && !line.startsWith("---");
}

function statusIcon(status: ToolExecutionPart["status"]): string {
  if (status === "success") return "✓";
  if (status === "error") return "✖";
  if (status === "running") return "●";
  return "○";
}

function statusLabel(status: ToolExecutionPart["status"]): string {
  if (status === "success") return "done";
  if (status === "error") return "failed";
  if (status === "running") return "running";
  return "pending";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getProperty(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function getString(value: unknown, key: string): string | undefined {
  const property = getProperty(value, key);
  return typeof property === "string" ? property : undefined;
}
