export function usesBlockScopedDate() {
  if (true) {
    function Date() { return { now() { return 42; } }; }
    return Date.now();
  }
  return null;
}
