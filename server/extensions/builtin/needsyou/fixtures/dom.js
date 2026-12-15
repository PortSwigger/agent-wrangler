import { state } from './timers.js';
import { BrowserWindow, PropertySymbol } from 'happy-dom';

// A client test that leaves a happy-dom window or a timer pending would keep
// its file's process alive after its last test. When a top-level test ends,
// every window it made is closed and every timer it set is unref'd (not
// cleared: a library's own timer may still be needed by a later test).
// Import this first in a suite that builds a happy-dom window.
const validate = BrowserWindow.prototype[PropertySymbol.validateJavaScriptExecutionEnvironment];
BrowserWindow.prototype[PropertySymbol.validateJavaScriptExecutionEnvironment] = function (...args) {
  if (state.depth) state.windows.push(this);
  return validate.apply(this, args);
};
