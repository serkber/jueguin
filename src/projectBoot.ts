// Imported first by every page entry: decides where the project's files are read and saved (dev server or a
// picked project folder, src/projectStorage.ts) before the page loads any data. Production game builds skip it.

import { initProjectStorage } from './projectStorage';
import { installUiControls } from './uiControls';

if (__DEBUG__) {
  installUiControls();  // shared slider / field look of every editor page
  // Stages read by the boot watchdog that vite.config.ts injects into every editor page
  (window as unknown as { __jueguinBoot?: string }).__jueguinBoot = 'choosing where files are read';
  await initProjectStorage();
  (window as unknown as { __jueguinBoot?: string }).__jueguinBoot = 'done';
}
