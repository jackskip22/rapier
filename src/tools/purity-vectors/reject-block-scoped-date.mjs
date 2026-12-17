if (false) {
  function Date() { return { now() { return 0; } }; }
}
export function readClock() {
  return Date.now();
}
