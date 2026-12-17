switch (1) {
  case 1:
    function fetch() { return 'never runs'; }
    break;
}
export function callRealFetch() {
  return fetch('https://example.invalid/');
}
