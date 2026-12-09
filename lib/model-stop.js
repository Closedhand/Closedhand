// lib/model-stop.js — lets the model thread stop between steps, so quitting
// never crashes it.
//
// A model job is many onnxruntime runs in a row (Florence-2 writes a caption
// one step at a time, a recording is embedded in parts), and onnxruntime-node
// starts each from setImmediate. A run starting while Node tears the thread
// down throws from C++, and the bot ended with "libc++abi: terminating due to
// uncaught exception of type Napi::Error" instead of exiting. Waiting a few
// seconds for the job was not enough: on 2026-12-06 a quit still crashed that
// way. So once asked to stop, every run and every model load is refused
// before it reaches onnxruntime: the job fails at its next step, the thread
// goes idle, and exiting then is clean. scripts/test-models-stop.js quits a
// real onnxruntime job this way.

function guardRuns(ort) {
  let stopping = false;
  const S = ort.InferenceSession;
  const run = S.prototype.run, create = S.create;
  const refuse = () => Promise.reject(new Error("Closedhand is stopping"));
  S.prototype.run = function (...args) { return stopping ? refuse() : run.apply(this, args); };
  S.create = function (...args) { return stopping ? refuse() : create.apply(this, args); };
  return () => { stopping = true; };
}

module.exports = { guardRuns };
