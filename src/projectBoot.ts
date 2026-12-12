// Imported first by every page entry: decides where the project's files are read and saved (dev server or a
// picked project folder, src/projectStorage.ts) before the page loads any data. Production game builds skip it.

import { initProjectStorage } from './projectStorage';

if (__DEBUG__) await initProjectStorage();
