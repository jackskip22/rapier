function a() {
  const Date = { now() { return 0; } };
  return Date.now();
}
function b() {
  return Date.now();
}
export const results = [a(), b()];
