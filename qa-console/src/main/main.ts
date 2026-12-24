// Entry point of the console (Electron main process).
import { app } from "electron";
import { prepareApp, startConsole } from "./bootstrap.ts";

if (!prepareApp()) {
  // Another copy is running; it has been asked to show its window.
  app.quit();
} else {
  startConsole().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    app.exit(1);
  });
}
