#!/usr/bin/env node
import { isMainThread } from "node:worker_threads";
import { runWorker, startCli } from "./cliThread.js";

// The same file runs as the main thread of the command and as its converter thread.
if (isMainThread) startCli(new URL(import.meta.url));
else await runWorker();
