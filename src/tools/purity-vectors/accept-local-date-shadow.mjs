export function usesLocalDate() {
  const Date = { now() { return 42; } };
  return Date.now();
}
