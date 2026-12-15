// Entry point of the desktop application (Electron main process).
import { app } from "electron";
import { startedHidden } from "./autostart.ts";
import { prepareApp, startDesktopApp } from "./bootstrap.ts";

if (!prepareApp()) {
  // Another copy is running; it has been asked to show its window.
  app.quit();
} else {
  startDesktopApp({ hidden: startedHidden(process.argv) }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    app.exit(1);
  });
}
