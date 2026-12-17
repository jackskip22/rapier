if (false) {
  function fetch() { return 'never runs'; }
}
export function callRealFetch() {
  return fetch('https://example.invalid/');
}
