function fetch(handle) {
  return { handle, delivered: true };
}
export function callLocalFetch() {
  return fetch('local-handle');
}
