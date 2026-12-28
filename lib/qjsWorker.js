import { parentPort, workerData } from 'node:worker_threads';
import { getQuickJS } from 'quickjs-emscripten';

const { guestProgram, timeoutMs } = workerData;
const MEMORY_LIMIT_BYTES = 24 * 1024 * 1024;
const MAX_STACK_BYTES = 512 * 1024;

let runtime = null;
let vm = null;
const startedAt = Date.now();
const deadline = startedAt + Math.min(2500, Math.max(100, Number(timeoutMs) || 1200));

function boundedGetString(vm, handle, maxChars) {
  if (vm.typeof(handle) !== 'string') return { ok: false, reason: 'not_string' };
  const lenHandle = vm.getProp(handle, 'length');
  let charLen = Infinity;
  try {
    charLen = vm.typeof(lenHandle) === 'number' ? vm.getNumber(lenHandle) : Infinity;
  } finally {
    try { lenHandle.dispose(); } catch {}
  }
  if (!Number.isFinite(charLen) || charLen > maxChars) {
    return { ok: false, reason: 'too_large' };
  }
  return { ok: true, value: vm.getString(handle) };
}

try {
  const QuickJS = await getQuickJS();
  runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);
  runtime.setMaxStackSize(MAX_STACK_BYTES);
  runtime.setInterruptHandler(() => Date.now() > deadline);

  vm = runtime.newContext();
  const evalHandle = vm.evalCode(guestProgram, 'user-strategy.js');
  if (evalHandle.error) {
    let msg = 'Strategy execution error.';
    try {
      const errStr = boundedGetString(vm, evalHandle.error, 2048);
      if (errStr.ok) {
        msg = errStr.value.slice(0, 300);
      } else if (errStr.reason === 'too_large') {
        msg = 'Strategy threw an oversized error message.';
      } else {
        const msgHandle = vm.getProp(evalHandle.error, 'message');
        try {
          const inner = boundedGetString(vm, msgHandle, 2048);
          if (inner.ok) msg = inner.value.slice(0, 300);
          else if (inner.reason === 'too_large') msg = 'Strategy threw an oversized error message.';
        } finally {
          try { msgHandle.dispose(); } catch {}
        }
      }
    } finally {
      try { evalHandle.error.dispose(); } catch {}
    }
    parentPort.postMessage({
      ok: false,
      error: /interrupted/i.test(msg)
        ? `Strategy execution timed out after ${timeoutMs}ms (infinite loop protection).`
        : msg,
    });
  } else {
    let rawJson = null;
    try {
      const valStr = boundedGetString(vm, evalHandle.value, 512_000);
      if (!valStr.ok) {
        parentPort.postMessage({
          ok: false,
          error: valStr.reason === 'too_large'
            ? 'Strategy output exceeded 512 KB limit.'
            : 'Strategy sandbox must return a JSON string payload.',
        });
      } else {
        rawJson = valStr.value;
      }
    } finally {
      try { evalHandle.value.dispose(); } catch {}
    }
    if (rawJson !== null) {
      if (Buffer.byteLength(rawJson, 'utf8') > 512_000) {
        parentPort.postMessage({ ok: false, error: 'Strategy output exceeded 512 KB limit.' });
      } else {
        parentPort.postMessage({ ok: true, rawJson, durationMs: Date.now() - startedAt });
      }
    }
  }
} catch (err) {
  parentPort.postMessage({ ok: false, error: err?.message || 'WASM sandbox execution failed.' });
} finally {
  if (vm) {
    try { vm.dispose(); } catch {}
  }
  if (runtime) {
    try { runtime.dispose(); } catch {}
  }
}
