// The exit code of main for a run stopped by Ctrl+C, 128 + SIGINT. The main thread of
// the command dies by SIGINT instead, which the shell shows as 130 too.
export const INTERRUPTED_CODE = 130;

// Ctrl+C stopped the run at a check of the converter. main reports it apart from the
// errors, after run() has written the summaries and given back the times.
export class Interrupted extends Error {
  constructor() {
    super("interrupted");
    this.name = "Interrupted";
  }
}
