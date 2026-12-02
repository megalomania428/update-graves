import { LitElement, css, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { SessionInfo } from "../api";
import { sessionLabel } from "../sessionLabels";
import "./ModalSurface";

/** Name or rename a session; an empty name removes the name. */
@customElement("session-rename-dialog")
export class SessionRenameDialog extends LitElement {
  @property({ attribute: false }) session?: SessionInfo;
  @property({ attribute: false }) onSubmit?: (name: string) => void | Promise<void>;
  @property({ attribute: false }) onCancel?: () => void;

  /** The edited name; undefined until the first edit, so the current name shows. */
  @state() private name: string | undefined;

  private currentName(): string {
    return this.name ?? this.session?.name ?? "";
  }

  private handleInput(event: InputEvent): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    this.name = event.target.value;
  }

  private handleSubmit(event: SubmitEvent): void {
    event.preventDefault();
    void this.submit();
  }

  private async submit(): Promise<void> {
    await this.onSubmit?.(this.currentName());
  }

  override render() {
    const title = this.session === undefined ? "Rename session" : `Rename “${sessionLabel(this.session)}”`;
    return html`
      <modal-surface
        .onClose=${() => this.onCancel?.()}
        .initialFocus=${"input[name='name']"}
        .label=${"Rename session"}
      >
        <form @submit=${(event: SubmitEvent) => { this.handleSubmit(event); }}>
          <header>
            <strong>${title}</strong>
            <button type="button" @click=${() => { this.onCancel?.(); }} aria-label="Close">×</button>
          </header>
          <div class="body">
            <label>
              Session name
              <input name="name" type="text" .value=${this.currentName()} @input=${(event: InputEvent) => { this.handleInput(event); }} autocomplete="off" />
            </label>
            <small class="hint">Leave empty to remove the name.</small>
          </div>
          <footer>
            <button type="button" @click=${() => { this.onCancel?.(); }}>Cancel</button>
            <button class="primary" type="submit">Rename</button>
          </footer>
        </form>
      </modal-surface>
    `;
  }

  static override styles = css`
    :host { position: fixed; inset: 0; z-index: 30; color: var(--pi-text); font: 14px system-ui, sans-serif; }
    modal-surface { --modal-surface-place-items: start center; --modal-surface-backdrop-padding: min(12vh, 90px) 0 0; --modal-surface-width: min(560px, calc(100vw - 40px)); --modal-surface-max-height: min(640px, calc(100vh - 40px)); }
    form { display: flex; flex-direction: column; min-height: 0; }
    header, footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px; border-bottom: 1px solid var(--pi-border); }
    footer { border-top: 1px solid var(--pi-border); border-bottom: 0; justify-content: end; }
    .body { display: grid; gap: 8px; padding: 12px; min-height: 0; overflow: auto; }
    label { display: grid; gap: 6px; color: var(--pi-muted); }
    input { box-sizing: border-box; width: 100%; border: 1px solid var(--pi-border); border-radius: 8px; background: var(--pi-bg); color: var(--pi-text); padding: 9px; font: var(--pi-control-font-size, 16px) system-ui, sans-serif; }
    input:focus-visible { outline: 2px solid var(--pi-accent); outline-offset: 1px; }
    .hint { color: var(--pi-muted); }
    button { border: 1px solid var(--pi-border); border-radius: 8px; background: var(--pi-surface); color: var(--pi-text); padding: 7px 9px; cursor: pointer; }
    header button { border: 0; background: transparent; color: var(--pi-muted); font-size: 22px; padding: 0 8px; }
    .primary { border-color: var(--pi-success-border); background: var(--pi-success-border); }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "session-rename-dialog": SessionRenameDialog;
  }
}
