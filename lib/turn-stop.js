// lib/turn-stop.js — Stop pressed on a reply's working line in the web chat.
//
// A reply working for a minute on the sandbox computer had Watch but no Stop,
// while a task's line had both (2026-12-09): things of one kind work the same.
// The press is kept against the reply it was meant for, so one that lands
// as that reply ends never stops the next. The reply takes it at its next
// step (lib/engine.js), as a task takes Stop after the step it is on.
const ctx = require("./context");

const asked = new Map();

function ask(userId) {
  const turn = ctx.currentAsk?.[userId];
  if (!turn) return false;
  asked.set(userId, turn);
  return true;
}

function take(userId) {
  const turn = asked.get(userId);
  if (!turn) return false;
  asked.delete(userId);
  return turn === ctx.currentAsk?.[userId];
}

module.exports = { ask, take };
