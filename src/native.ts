import { dlopen, FFIType } from "bun:ffi";

const LIBC = process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";

const openFlock = () => dlopen(LIBC, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }).symbols;
const openClonefile = () => dlopen(LIBC, { clonefile: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 } }).symbols;

let flockSymbols: ReturnType<typeof openFlock> | null = null;
let cloneSymbols: ReturnType<typeof openClonefile> | null = null;

const LOCK_EXCLUSIVE_NONBLOCKING = 6;
const LOCK_UNLOCK = 8;

/** Takes an exclusive `flock` on an open file without waiting; true when this process now holds it. */
export function tryLock(fd: number) {
  flockSymbols ??= openFlock();

  return flockSymbols.flock(fd, LOCK_EXCLUSIVE_NONBLOCKING) === 0;
}

/** Releases a lock taken with `tryLock`. Closing the file or exiting releases it too. */
export function unlock(fd: number) {
  flockSymbols ??= openFlock();
  flockSymbols.flock(fd, LOCK_UNLOCK);
}

const cString = (text: string) => Buffer.from(`${text}\0`);

/** On macOS, clones a whole directory tree with one `clonefile(2)` call. False when it couldn't (another volume, or not macOS). */
export function cloneTree(source: string, target: string) {
  if (process.platform !== "darwin") return false;
  cloneSymbols ??= openClonefile();

  return cloneSymbols.clonefile(cString(source), cString(target), 0) === 0;
}
