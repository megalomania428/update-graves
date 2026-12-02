import { LitElement, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { writeClipboardText } from "../clipboard";
import { toSafeMarkdownHtml } from "../formatting/markdown";
import { selectInlineCodeOnDoubleClick } from "../formatting/inlineCodeSelection";
import { findWrapAnchor, measureAnchorTop } from "../formatting/wrapAnchor";
import { formattedTextStyles } from "./shared";

interface CodeBlockState {
  wrapped: boolean;
  pinned: boolean;
  scrollTop: number;
  scrollLeft: number;
}

const CODE_WRAP_LABEL = "Wrap long lines in code block";
const PINNED_DISTANCE = 4;

@customElement("formatted-text")
export class FormattedText extends LitElement {
  @property() text = "";
  private readonly codeBlockStates = new Map<number, CodeBlockState>();
  private readonly untouchedBlocks = new Map<number, boolean>();
  private textExtended = false;
  private textStreaming = false;

  override render() {
    return html`<div class="formatted" dir="auto" @click=${this.onFormattedClick} @dblclick=${selectInlineCodeOnDoubleClick}>${unsafeHTML(toSafeMarkdownHtml(this.text))}</div>`;
  }

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (!changed.has("text")) return;
    const previous = changed.get("text");
    this.textExtended = typeof previous === "string" && previous !== "" && this.text.startsWith(previous.trimEnd() || previous);
    if (!this.textExtended) {
      this.textStreaming = false;
      this.codeBlockStates.clear();
      this.resetCodeBlocks();
      return;
    }
    this.saveCodeBlockStates(!this.textStreaming);
    this.textStreaming = true;
  }

  override updated(): void {
    this.enhanceCodeBlocks();
  }

  private saveCodeBlockStates(pinUntouched: boolean): void {
    this.renderRoot.querySelectorAll(".code-block-wrapper").forEach((wrapper) => {
      if (!(wrapper instanceof HTMLElement)) return;
      const index = Number(wrapper.dataset["codeBlockIndex"]);
      const pre = wrapper.querySelector(":scope > pre");
      if (!Number.isInteger(index) || !(pre instanceof HTMLPreElement)) return;
      const saved = this.codeBlockStates.get(index);
      const hidden = pre.getClientRects().length === 0;
      if (saved !== undefined && (hidden || (pre.hasAttribute("data-restore-pending") && pre.scrollTop === 0 && pre.scrollLeft === 0))) {
        this.codeBlockStates.set(index, { ...saved, wrapped: pre.classList.contains("wrap") });
        return;
      }
      pre.removeAttribute("data-restore-pending");
      const untouched = pinUntouched && saved === undefined && pre.scrollTop === 0;
      const pinned = !hidden && pre.scrollHeight - pre.clientHeight - pre.scrollTop <= PINNED_DISTANCE;
      if (untouched) this.untouchedBlocks.set(index, pinned);
      this.codeBlockStates.set(index, {
        wrapped: pre.classList.contains("wrap"),
        pinned: untouched || pinned,
        scrollTop: pre.scrollTop,
        scrollLeft: pre.scrollLeft,
      });
    });
  }

  private resetCodeBlocks(): void {
    this.renderRoot.querySelectorAll(".code-block-wrapper").forEach((wrapper) => {
      const pre = wrapper.querySelector(":scope > pre");
      const button = wrapper.querySelector(":scope > .code-wrap-button");
      if (!(pre instanceof HTMLPreElement) || !(button instanceof HTMLButtonElement)) return;
      setCodeWrap(pre, button, false);
      pre.scrollTop = 0;
      pre.scrollLeft = 0;
    });
  }

  private enhanceCodeBlocks(): void {
    const restored: { element: HTMLPreElement; state: CodeBlockState }[] = [];
    let index = 0;
    this.renderRoot.querySelectorAll("pre").forEach((element) => {
      if (!(element instanceof HTMLPreElement)) return;
      if (element.parentElement?.classList.contains("code-block-wrapper") === true) {
        const state = this.textExtended ? this.codeBlockStates.get(index) : undefined;
        if (state !== undefined && (state.pinned || element.hasAttribute("data-restore-pending") || element.getClientRects().length === 0)) restored.push({ element, state });
        index += 1;
        return;
      }
      const code = element.querySelector("code");
      if (!(code instanceof HTMLElement)) return;
      const blockIndex = index;
      index += 1;
      const wrapper = document.createElement("div");
      wrapper.className = "code-block-wrapper";
      wrapper.dataset["codeBlockIndex"] = String(blockIndex);
      element.setAttribute("part", "code-block");
      const wrapButton = document.createElement("button");
      wrapButton.type = "button";
      wrapButton.className = "code-wrap-button";
      wrapButton.title = CODE_WRAP_LABEL;
      wrapButton.setAttribute("aria-label", CODE_WRAP_LABEL);
      const wrapIcon = document.createElement("span");
      wrapIcon.setAttribute("aria-hidden", "true");
      wrapIcon.textContent = "⎆";
      wrapButton.append(wrapIcon);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "code-copy-button";
      button.title = "Copy code block";
      button.setAttribute("aria-label", "Copy code block");
      const icon = document.createElement("span");
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = "⧉";
      button.append(icon);
      element.before(wrapper);
      wrapper.append(element, wrapButton, button);
      let state = this.codeBlockStates.get(blockIndex);
      if (state === undefined && this.textExtended) {
        state = { wrapped: false, pinned: isTrailingBlock(wrapper, this.renderRoot), scrollTop: 0, scrollLeft: 0 };
        this.codeBlockStates.set(blockIndex, state);
      }
      setCodeWrap(element, wrapButton, state?.wrapped === true);
      if (state !== undefined) restored.push({ element, state });
    });
    for (const [blockIndex, pinned] of this.untouchedBlocks) {
      const state = this.codeBlockStates.get(blockIndex);
      const wrapper = this.renderRoot.querySelector(`.code-block-wrapper[data-code-block-index="${String(blockIndex)}"]`);
      if (state !== undefined && (wrapper === null || !isTrailingBlock(wrapper, this.renderRoot))) state.pinned = pinned;
    }
    this.untouchedBlocks.clear();
    this.textExtended = false;
    for (const { element, state } of restored) {
      if (element.getClientRects().length === 0) {
        element.setAttribute("data-restore-pending", "");
        continue;
      }
      element.removeAttribute("data-restore-pending");
      element.scrollLeft = state.scrollLeft;
      element.scrollTop = state.pinned ? element.scrollHeight : state.scrollTop;
    }
  }

  private readonly onFormattedClick = (event: MouseEvent): void => {
    if (!(event.target instanceof Element)) return;
    const wrapButton = event.target.closest(".code-wrap-button");
    if (wrapButton instanceof HTMLButtonElement) {
      this.toggleCodeWrap(wrapButton);
      return;
    }
    const button = event.target.closest(".code-copy-button");
    if (!(button instanceof HTMLButtonElement)) return;
    const wrapper = button.closest(".code-block-wrapper");
    if (!(wrapper instanceof HTMLElement)) return;
    const code = wrapper.querySelector("pre code");
    if (!(code instanceof HTMLElement)) return;
    void this.copyCode(code.textContent, button);
  };

  private toggleCodeWrap(button: HTMLButtonElement): void {
    const wrapper = button.closest(".code-block-wrapper");
    if (!(wrapper instanceof HTMLElement)) return;
    const index = Number(wrapper.dataset["codeBlockIndex"]);
    const pre = wrapper.querySelector(":scope > pre");
    if (!Number.isInteger(index) || !(pre instanceof HTMLPreElement)) return;
    const range = pre.scrollHeight - pre.clientHeight;
    const pinned = range > 0 && range - pre.scrollTop <= PINNED_DISTANCE;
    const ratio = range <= 0 ? 0 : pre.scrollTop / range;
    const anchor = range <= 0 || pinned ? undefined : findWrapAnchor(pre);
    const wrapped = !pre.classList.contains("wrap");
    this.codeBlockStates.set(index, { pinned: false, scrollTop: 0, scrollLeft: 0, ...this.codeBlockStates.get(index), wrapped });
    setCodeWrap(pre, button, wrapped);
    if (range <= 0) return;
    if (pinned) {
      pre.scrollTop = pre.scrollHeight;
      return;
    }
    const anchorTop = anchor === undefined ? undefined : measureAnchorTop(pre, anchor);
    if (anchor !== undefined && anchorTop !== undefined) {
      pre.scrollTop += anchorTop - pre.getBoundingClientRect().top - anchor.distance;
      return;
    }
    pre.scrollTop = ratio * Math.max(0, pre.scrollHeight - pre.clientHeight);
  }

  private async copyCode(text: string, button: HTMLButtonElement): Promise<void> {
    const copied = await writeClipboardText(text);
    this.setCopyButtonState(button, copied ? "copied" : "failed");
    window.setTimeout(() => {
      this.setCopyButtonState(button, "idle");
    }, 1200);
  }

  private setCopyButtonState(button: HTMLButtonElement, state: "idle" | "copied" | "failed"): void {
    const icon = button.querySelector("span");
    if (icon !== null) icon.textContent = state === "copied" ? "✓" : "⧉";
    const label = state === "copied" ? "Copied code block" : state === "failed" ? "Failed to copy code block" : "Copy code block";
    button.title = label;
    button.setAttribute("aria-label", label);
  }

  static override styles = formattedTextStyles;
}

function isTrailingBlock(wrapper: Element, root: Node): boolean {
  for (let node: Node | null = wrapper; node !== null && node !== root; node = node.parentNode) {
    for (let next = node.nextSibling; next !== null; next = next.nextSibling) {
      if (next.nodeType === Node.ELEMENT_NODE) return false;
      if (next.nodeType === Node.TEXT_NODE && next.textContent?.trim() !== "") return false;
    }
  }
  return true;
}

function setCodeWrap(pre: HTMLPreElement, button: HTMLButtonElement, wrapped: boolean): void {
  pre.classList.toggle("wrap", wrapped);
  button.setAttribute("aria-pressed", String(wrapped));
}
