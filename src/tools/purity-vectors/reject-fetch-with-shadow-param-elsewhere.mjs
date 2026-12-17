function withLocalFetch(fetch) {
  return fetch('local-handle');
}
function callsRealFetch() {
  return fetch('https://example.invalid/');
}
export const results = [withLocalFetch, callsRealFetch];
