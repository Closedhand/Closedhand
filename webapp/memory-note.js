// webapp/memory-note.js: said in setup when Docker was given less memory than
// Closedhand needs, and where to give it more. Docker Desktop starts some
// computers on 2 GB, whatever they have, and Closedhand is slow in that.

const NEEDS_BYTES = 3.6e9; // "4 GB", less what the system keeps for itself

// release: the kernel's name for itself, which tells Docker Desktop's own
// Linux ("linuxkit") from the one Windows runs ("microsoft") and a real one.
function memoryNote({ bytes = require("os").totalmem(), release = require("os").release(), container = !!process.env.CLOSEDHAND_CONTAINER, windowsApp = !!process.env.CLOSEDHAND_WINDOWS_APP } = {}) {
  if (!container || bytes >= NEEDS_BYTES) return null;
  const has = Math.max(1, Math.round(bytes / 1e9));
  // In Closedhand for Windows nobody chose a limit, and most have no other use
  // for WSL: it is half of what the PC has.
  if (windowsApp) return `This PC gives Closedhand ${has} GB of memory, half of what it has, and Closedhand needs about 4 GB to run well. Replies can be slow while other programs are open.`;
  const slow = `has ${has} GB of memory and Closedhand needs about 4 GB to run well.`;
  if (/linuxkit/i.test(release)) return `Docker ${slow} To give it more, open Docker Desktop's settings, choose Resources and raise the memory limit to 4 GB or more.`;
  if (/microsoft/i.test(release)) return `Docker ${slow} Windows gives it half of this PC's memory. To give it more, put these two lines in a file named .wslconfig in your user folder, then restart the PC: [wsl2] and memory=4GB.`;
  return `This computer ${slow}`;
}

module.exports = { memoryNote };
